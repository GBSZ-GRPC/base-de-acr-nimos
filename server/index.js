import "dotenv/config";
import express from "express";
import compression from "compression";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import multer from "multer";
import { randomUUID, createHash } from "node:crypto";
import { createReadStream, mkdirSync, readFileSync, unlinkSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pool, parseJson } from "./db.js";
import bcrypt from "bcryptjs";
import { authenticate, issueToken, requireRole } from "./auth.js";
import { publicCatalogRecord, publicCatalogSummary } from "./public-catalog.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const uploadDir = path.resolve(process.env.PRIVATE_UPLOAD_DIR || path.join(root, "private_uploads"));
mkdirSync(uploadDir, { recursive: true });
const app = express();
const publicConsultation = process.env.PUBLIC_CONSULTATION === "true";
app.disable("x-powered-by");
if (process.env.TRUST_LOOPBACK_PROXY === "true") app.set("trust proxy", "loopback");
app.use(helmet({ contentSecurityPolicy: false, crossOriginResourcePolicy: { policy: "same-origin" } }));
if (publicConsultation) {
  app.use(compression());
  app.use("/api", (req, res, next) => {
    if (!["GET", "HEAD"].includes(req.method) || req.path !== "/acronimos") {
      return res.status(403).json({ error: "Somente consulta ao catálogo público." });
    }
    next();
  });
  app.use("/api/acronimos", rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: true, legacyHeaders: false }));
  app.get("/backend-config.js", (_req, res) => res.type("application/javascript").send(
    `window.ACRONYM_BACKEND_CONFIG = { provider: "mariadb", publicConsultation: true };
    window.getAcronymSupabaseClient = () => null;
    document.documentElement.classList.add("public-consultation");
    const publicUrl = new URL(location.href);
    if (publicUrl.searchParams.has("view")) {
      publicUrl.searchParams.delete("view");
      history.replaceState(null, "", publicUrl);
    }`
  ));
  app.get(["/editor.js", "/maintenance.js"], (_req, res) => res.type("application/javascript").send("// Consulta pública."));
}
app.use(express.json({ limit: "20mb", type: "application/json" }));
app.use("/api/auth/login", rateLimit({ windowMs: 15 * 60 * 1000, limit: 20, standardHeaders: true, legacyHeaders: false }));
app.use(express.static(path.join(root, "dist"), { index: "index.html", etag: true }));

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, uploadDir),
    filename: (_req, _file, cb) => cb(null, randomUUID())
  }),
  limits: { fileSize: 10 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => cb(null, ["image/png", "image/jpeg", "image/webp", "image/gif"].includes(file.mimetype))
});

const asyncRoute = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const badRequest = (message) => Object.assign(new Error(message), { status: 400 });
const notFound = (message = "Registro não encontrado.") => Object.assign(new Error(message), { status: 404 });
const conflict = () => Object.assign(new Error("CONFLITO_VERSAO_DOCUMENTO"), { status: 409 });
const requireText = (value, label, max = 500) => {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) throw badRequest(`${label} é obrigatório e deve ter até ${max} caracteres.`);
  return value.trim();
};
const docRow = (row) => ({ ...row, conteudo: parseJson(row.conteudo) });
const summary = (row) => ({
  id: row.id, titulo: row.titulo, status: row.status, versao_atual: row.versao_atual,
  lock_version: row.lock_version, autor_id: row.autor_id, atualizado_por: row.atualizado_por,
  criado_em: row.criado_em, atualizado_em: row.atualizado_em
});

function safeDocumentContent(value) {
  if (!value || typeof value !== "object" || Array.isArray(value) || value.type !== "doc") throw badRequest("Conteúdo inválido: esperado documento estruturado.");
  if (Buffer.byteLength(JSON.stringify(value), "utf8") > 5 * 1024 * 1024) throw badRequest("O documento excede o limite de 5 MiB.");
  const safeProtocols = new Set(["http:","https:","mailto:","tel:"]);
  const visit = (node) => {
    if (!node || typeof node !== "object") return;
    if (node.type === "image") {
      if (node.attrs) node.attrs.src = null;
      if (!node.attrs?.storagePath) throw badRequest("Imagens precisam ser enviadas pelo editor.");
    }
    for (const mark of node.marks || []) {
      if (mark.type === "link" && mark.attrs?.href) {
        try {
          const href = String(mark.attrs.href).trim();
          const parsed = new URL(href, "https://local.invalid");
          if (/[\u0000-\u001f\u007f]/u.test(href) || !safeProtocols.has(parsed.protocol) && !href.startsWith("/") || href.startsWith("//")) delete mark.attrs.href;
        } catch { delete mark.attrs.href; }
      }
    }
    (node.content || []).forEach(visit);
  };
  visit(value);
  return value;
}

function collectReferenceCounts(content) {
  const counts = new Map();
  const visit=(node)=>{
    const id=node?.type==="acronymRef"?node.attrs?.acronymId:null;
    if(typeof id==="string"&&id) counts.set(id,(counts.get(id)||0)+1);
    if(node?.type==="formulaInline"||node?.type==="formulaBlock") {
      let refs=node.attrs?.refs;
      if(typeof refs==="string") { try { refs=JSON.parse(refs); } catch { refs={}; } }
      for(const ref of Object.values(refs||{})) if(typeof ref?.acronymId==="string"&&ref.acronymId) counts.set(ref.acronymId,(counts.get(ref.acronymId)||0)+1);
    }
    (node?.content||[]).forEach(visit);
  };
  visit(content); return counts;
}

async function snapshotAndIndexReferences(conn,documentId,content) {
  const references=collectReferenceCounts(content);
  await conn.execute("DELETE FROM documento_acronimos WHERE documento_id=?",[documentId]);
  if(!references.size) return {};
  const ids=[...references.keys()]; const marks=ids.map(()=>"?").join(",");
  const [rows]=await conn.execute(`SELECT id,acronimo,payload,ativo,atualizado_em FROM acronimos WHERE id IN (${marks})`,ids);
  const byId=new Map(rows.map(row=>[row.id,row])); const snapshot={};
  for(const [id,count] of references){
    const row=byId.get(id); if(!row) throw badRequest("ACRONIMO_REFERENCIADO_NAO_ENCONTRADO");
    const record={...parseJson(row.payload),id:row.id,acronimo:row.acronimo,active:Boolean(row.ativo),updated_at:row.atualizado_em};
    snapshot[id]=record;
    await conn.execute("INSERT INTO documento_acronimos(documento_id,acronimo_id,quantidade_ocorrencias) VALUES(?,?,?)",[documentId,id,count]);
  }
  return snapshot;
}

async function canReadDocument(user, id, conn = pool) {
  const [rows] = await conn.execute(
    `SELECT d.id FROM documentos d LEFT JOIN documento_permissoes p ON p.documento_id=d.id AND p.usuario_id=?
     WHERE d.id=? AND d.excluido_em IS NULL AND (d.autor_id=? OR p.usuario_id=? OR ?='admin') LIMIT 1`,
    [user.id, id, user.id, user.id, user.papel]
  );
  return Boolean(rows[0]);
}

async function canEditDocument(user, id, conn = pool) {
  const [rows] = await conn.execute(
    `SELECT d.id FROM documentos d LEFT JOIN documento_permissoes p ON p.documento_id=d.id AND p.usuario_id=?
     WHERE d.id=? AND d.excluido_em IS NULL AND (d.autor_id=? OR p.permissao IN ('editor','publicador') OR ?='admin') LIMIT 1`,
    [user.id, id, user.id, user.papel]
  );
  return Boolean(rows[0]);
}

async function canPublishDocument(user,id,conn=pool) {
  if(user.papel==="admin") return true;
  const [rows]=await conn.execute(`SELECT d.id FROM documentos d LEFT JOIN documento_permissoes p ON p.documento_id=d.id AND p.usuario_id=?
    WHERE d.id=? AND d.excluido_em IS NULL AND (d.autor_id=? OR p.permissao='publicador') LIMIT 1`,[user.id,id,user.id]);
  return Boolean(rows[0]);
}

async function canManageDocumentAccess(user,id,conn=pool) {
  if(user.papel==="admin") return true;
  const [rows]=await conn.execute("SELECT id FROM documentos WHERE id=? AND autor_id=? AND excluido_em IS NULL LIMIT 1",[id,user.id]);
  return Boolean(rows[0]);
}

async function syncAcronymNotebooks(conn, payload) {
  const entries = Array.isArray(payload.cadernos) && payload.cadernos.length
    ? payload.cadernos
    : [{ titulo: payload.caderno_origem, versao: payload.versao_regra, codigo: ({
      "Preço de Liquidação das Diferenças": "00", "Medição Física": "01", "Medição Contábil": "02"
    })[payload.caderno_origem] || payload.caderno_origem }];
  await conn.execute("DELETE FROM acronimo_caderno WHERE acronimo_id=?", [payload.id]);
  for (const entry of entries) {
    const name = String(entry.titulo || entry.nome || "Caderno não informado");
    const version = String(entry.versao || payload.versao_regra || "2026.1.0");
    const code = String(entry.codigo || name);
    await conn.execute("INSERT INTO cadernos(id,codigo,nome,versao,ativo) VALUES(?,?,?,?,TRUE) ON DUPLICATE KEY UPDATE nome=VALUES(nome),ativo=TRUE", [randomUUID(),code,name,version]);
    const [notebooks] = await conn.execute("SELECT id FROM cadernos WHERE codigo=? AND versao=? LIMIT 1", [code,version]);
    if (notebooks[0]) await conn.execute("INSERT IGNORE INTO acronimo_caderno(acronimo_id,caderno_id,numero_linha,fornecedor) VALUES(?,?,?,?)", [payload.id,notebooks[0].id,payload.numero_linha_comando == null ? null : String(payload.numero_linha_comando),payload.fornecedor_dado || null]);
  }
}

app.get("/api/health", asyncRoute(async (_req, res) => {
  await pool.query("SELECT 1");
  res.json({ status: "ok", database: "mariadb" });
}));

app.post("/api/auth/login", asyncRoute(async (req, res) => {
  const email = requireText(req.body?.email, "E-mail", 320).toLowerCase();
  const password = requireText(req.body?.password, "Senha", 200);
  const [rows] = await pool.execute("SELECT id,email,senha_hash,papel,ativo FROM usuarios WHERE email=? LIMIT 1", [email]);
  const user = rows[0];
  if (!user?.ativo || !await bcrypt.compare(password, user.senha_hash)) {
    return res.status(401).json({ error: "E-mail ou senha inválidos." });
  }
  res.cookie("ccee_session",issueToken(user),{httpOnly:true,secure:process.env.COOKIE_SECURE==="true",sameSite:"strict",path:"/",maxAge:8*60*60*1000});
  res.json({ user: { id: user.id, email: user.email, papel: user.papel } });
}));

app.get("/api/auth/me", authenticate, (req, res) => res.json({ user: req.user }));
app.post("/api/auth/logout", (_req, res) => { res.clearCookie("ccee_session",{httpOnly:true,secure:process.env.COOKIE_SECURE==="true",sameSite:"strict",path:"/"}); res.status(204).end(); });

app.get("/api/usuarios",authenticate,requireRole("admin"),asyncRoute(async(_req,res)=>{
  const [rows]=await pool.execute("SELECT id,email,papel,ativo,criado_em FROM usuarios ORDER BY email"); res.json(rows);
}));
app.post("/api/usuarios",authenticate,requireRole("admin"),asyncRoute(async(req,res)=>{
  const email=requireText(req.body?.email,"E-mail",320).toLowerCase();
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw badRequest("E-mail inválido.");
  const papel=["admin","editor","leitor"].includes(req.body?.papel)?req.body.papel:"leitor";
  const senha_hash=await (await import("./auth.js")).hashPassword(req.body?.password);
  const id=randomUUID(); await pool.execute("INSERT INTO usuarios(id,email,senha_hash,papel,ativo) VALUES(?,?,?,?,TRUE)",[id,email,senha_hash,papel]);
  res.status(201).json({id,email,papel,ativo:true});
}));

app.get("/api/acronimos", asyncRoute(async (req, res) => {
  const term = String(req.query.q || "").trim();
  const caderno = String(req.query.caderno || "").trim();
  const version = String(req.query.versao || "").trim();
  const id = publicConsultation ? String(req.query.id || "").trim() : "";
  const params = [];
  let sql = `SELECT a.id,a.acronimo,a.payload,a.ativo,a.atualizado_em,
      COALESCE(JSON_ARRAYAGG(JSON_OBJECT('id',c.id,'codigo',c.codigo,'titulo',c.nome,'versao',c.versao)),JSON_ARRAY()) AS cadernos
    FROM acronimos a LEFT JOIN acronimo_caderno ac ON ac.acronimo_id=a.id
    LEFT JOIN cadernos c ON c.id=ac.caderno_id WHERE a.ativo=TRUE`;
  if (term) { sql += " AND (a.acronimo LIKE ? OR JSON_UNQUOTE(JSON_EXTRACT(a.payload,'$.nome_extenso')) LIKE ? OR JSON_UNQUOTE(JSON_EXTRACT(a.payload,'$.descricao')) LIKE ?)"; params.push(`%${term}%`,`%${term}%`,`%${term}%`); }
  if (caderno) { sql += " AND (c.codigo=? OR c.nome=?)"; params.push(caderno,caderno); }
  if (version) { sql += " AND c.versao=?"; params.push(version); }
  if (id) { sql += " AND a.id=?"; params.push(id); }
  sql += " GROUP BY a.id,a.acronimo,a.payload,a.ativo,a.atualizado_em ORDER BY a.acronimo";
  const [rows] = await pool.execute(sql, params);
  const records = rows.map((row) => ({ ...parseJson(row.payload), id: row.id, acronimo: row.acronimo, active: Boolean(row.ativo), updated_at: row.atualizado_em, cadernos: parseJson(row.cadernos || "[]") }));
  if (!publicConsultation) return res.json(records);
  return res.json(records.map(req.query.resumo === "1" ? publicCatalogSummary : publicCatalogRecord));
}));

app.post("/api/acronimos/resolver", asyncRoute(async (req,res)=>{
  const ids=Array.isArray(req.body?.ids)?[...new Set(req.body.ids.filter((id)=>typeof id==="string"))]:[];
  if(ids.length>2000) throw badRequest("Limite de 2.000 referências por consulta.");
  if(!ids.length) return res.json([]);
  const marks=ids.map(()=>"?").join(",");
  const [rows]=await pool.execute(`SELECT id,acronimo,payload,ativo,atualizado_em FROM acronimos WHERE id IN (${marks})`,ids);
  res.json(rows.map(row=>({...parseJson(row.payload),id:row.id,acronimo:row.acronimo,active:Boolean(row.ativo),updated_at:row.atualizado_em})));
}));

app.get("/api/anexos/:id/url",authenticate,asyncRoute(async(req,res)=>{
  const [rows]=await pool.execute("SELECT documento_id FROM documento_anexos WHERE id=? AND excluido_em IS NULL",[req.params.id]);
  if(!rows[0]||!await canReadDocument(req.user,rows[0].documento_id)) throw notFound("Imagem não encontrada ou sem autorização.");
  const secret=process.env.APP_JWT_SECRET;
  const token=(await import("jsonwebtoken")).default.sign({attachmentId:req.params.id},secret,{expiresIn:"15m",issuer:"localizador-ccee-imagem"});
  res.json({url:`/api/imagens/${encodeURIComponent(req.params.id)}?token=${encodeURIComponent(token)}`});
}));

app.get("/api/imagens/:id",asyncRoute(async(req,res)=>{
  let claims;
  try { claims=(await import("jsonwebtoken")).default.verify(String(req.query.token||""),process.env.APP_JWT_SECRET,{issuer:"localizador-ccee-imagem"}); }
  catch { return res.status(401).end(); }
  if(claims.attachmentId!==req.params.id) return res.status(403).end();
  const [rows]=await pool.execute("SELECT caminho,tipo FROM documento_anexos WHERE id=? AND excluido_em IS NULL",[req.params.id]);
  if(!rows[0]) return res.status(404).end();
  res.type(rows[0].tipo); createReadStream(path.join(uploadDir,rows[0].caminho)).pipe(res);
}));

app.post("/api/acronimos", authenticate, requireRole("admin","editor"), asyncRoute(async (req, res) => {
  const payload = req.body?.payload;
  const id = requireText(payload?.id, "ID", 191);
  const acronym = requireText(payload?.acronimo, "Acrônimo", 191);
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.execute("INSERT INTO acronimos(id,acronimo,payload,ativo,atualizado_por) VALUES(?,?,?,TRUE,?)", [id,acronym,JSON.stringify(payload),req.user.id]);
    await syncAcronymNotebooks(conn,payload);
    await conn.execute("INSERT INTO acronimos_auditoria(acronimo_id,acao,depois,alterado_por) VALUES(?,'INSERT',?,?)", [id,JSON.stringify(payload),req.user.id]);
    await conn.commit(); res.status(201).json(payload);
  } catch (error) { await conn.rollback(); throw error; } finally { conn.release(); }
}));

app.put("/api/acronimos/:id", authenticate, requireRole("admin","editor"), asyncRoute(async (req, res) => {
  const payload = req.body?.payload;
  if(payload?.id!==req.params.id) throw badRequest("O ID do acrônimo não pode ser alterado.");
  const acronym = requireText(payload?.acronimo, "Acrônimo", 191);
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [currentRows] = await conn.execute("SELECT payload FROM acronimos WHERE id=? FOR UPDATE", [req.params.id]);
    if (!currentRows[0]) throw notFound();
    await conn.execute("UPDATE acronimos SET acronimo=?,payload=?,ativo=TRUE,atualizado_por=? WHERE id=?", [acronym,JSON.stringify(payload),req.user.id,req.params.id]);
    await syncAcronymNotebooks(conn,{...payload,id:req.params.id});
    await conn.execute("INSERT INTO acronimos_auditoria(acronimo_id,acao,antes,depois,alterado_por) VALUES(?,'UPDATE',?,?,?)", [req.params.id,currentRows[0].payload,JSON.stringify(payload),req.user.id]);
    await conn.commit(); res.json(payload);
  } catch (error) { await conn.rollback(); throw error; } finally { conn.release(); }
}));

app.delete("/api/acronimos/:id", authenticate, requireRole("admin","editor"), asyncRoute(async (req, res) => {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.execute("SELECT payload FROM acronimos WHERE id=? FOR UPDATE", [req.params.id]);
    if (!rows[0]) throw notFound();
    await conn.execute("UPDATE acronimos SET ativo=FALSE,atualizado_por=? WHERE id=?", [req.user.id,req.params.id]);
    await conn.execute("INSERT INTO acronimos_auditoria(acronimo_id,acao,antes,alterado_por) VALUES(?,'DELETE',?,?)", [req.params.id,rows[0].payload,req.user.id]);
    await conn.commit(); res.status(204).end();
  } catch (error) { await conn.rollback(); throw error; } finally { conn.release(); }
}));

app.get("/api/cadernos", asyncRoute(async (_req, res) => {
  const [rows] = await pool.execute("SELECT id,codigo,nome,versao,ativo FROM cadernos WHERE ativo=TRUE ORDER BY codigo,versao");
  res.json(rows);
}));

app.get("/api/documentos", authenticate, asyncRoute(async (req, res) => {
  const search = `%${String(req.query.q || "").trim()}%`;
  const [rows] = await pool.execute(
    `SELECT DISTINCT d.* FROM documentos d LEFT JOIN documento_permissoes p ON p.documento_id=d.id AND p.usuario_id=?
     WHERE d.excluido_em IS NULL AND (d.autor_id=? OR p.usuario_id=? OR ?='admin') AND d.titulo LIKE ? ORDER BY d.atualizado_em DESC`,
    [req.user.id,req.user.id,req.user.id,req.user.papel,search]
  );
  res.json(rows.map(summary));
}));

app.post("/api/documentos", authenticate, requireRole("admin","editor"), asyncRoute(async (req, res) => {
  const title = requireText(req.body?.titulo, "Título");
  const id = randomUUID();
  const content = { type: "doc", content: [{ type: "paragraph" }] };
  await pool.execute("INSERT INTO documentos(id,titulo,conteudo,autor_id,atualizado_por) VALUES(?,?,?,?,?)", [id,title,JSON.stringify(content),req.user.id,req.user.id]);
  const [rows] = await pool.execute("SELECT * FROM documentos WHERE id=?", [id]);
  res.status(201).json(docRow(rows[0]));
}));

app.get("/api/documentos/:id", authenticate, asyncRoute(async (req, res) => {
  if (!await canReadDocument(req.user,req.params.id)) throw notFound("Documento não encontrado ou sem autorização.");
  const [rows] = await pool.execute("SELECT * FROM documentos WHERE id=? AND excluido_em IS NULL", [req.params.id]);
  if (!rows[0]) throw notFound();
  res.json(docRow(rows[0]));
}));

app.put("/api/documentos/:id", authenticate, asyncRoute(async (req, res) => {
  const { titulo,conteudo,pasta_id,lock_version,schema_version } = req.body || {};
  if (!await canEditDocument(req.user,req.params.id)) throw notFound("Documento não encontrado ou sem autorização.");
  requireText(titulo,"Título");
  const cleanContent=safeDocumentContent(conteudo);
  if (!Number.isInteger(lock_version) || Number(schema_version)!==1) throw badRequest("Versão do conteúdo inválida.");
  const conn=await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [current]=await conn.execute("SELECT lock_version FROM documentos WHERE id=? AND excluido_em IS NULL FOR UPDATE",[req.params.id]);
    if(!current[0]) throw notFound("Documento não encontrado.");
    if(Number(current[0].lock_version)!==lock_version) throw conflict();
    await conn.execute("UPDATE documentos SET titulo=?,conteudo=?,pasta_id=?,schema_version=?,lock_version=lock_version+1,atualizado_por=? WHERE id=?",[titulo,JSON.stringify(cleanContent),pasta_id||null,1,req.user.id,req.params.id]);
    await snapshotAndIndexReferences(conn,req.params.id,cleanContent);
    await conn.commit();
    const [rows]=await pool.execute("SELECT * FROM documentos WHERE id=?",[req.params.id]); res.json(docRow(rows[0]));
  } catch(error){await conn.rollback();throw error;} finally{conn.release();}
}));

app.patch("/api/documentos/:id", authenticate, asyncRoute(async (req, res) => {
  const title = requireText(req.body?.titulo,"Título");
  const version = Number(req.body?.lock_version);
  if (!await canEditDocument(req.user,req.params.id)) throw notFound("Documento não encontrado ou sem autorização.");
  const [result] = await pool.execute("UPDATE documentos SET titulo=?,lock_version=lock_version+1,atualizado_por=? WHERE id=? AND lock_version=? AND excluido_em IS NULL", [title,req.user.id,req.params.id,version]);
  if (!result.affectedRows) throw conflict();
  const [rows] = await pool.execute("SELECT * FROM documentos WHERE id=?", [req.params.id]); res.json(docRow(rows[0]));
}));

app.delete("/api/documentos/:id", authenticate, asyncRoute(async (req, res) => {
  const version = Number(req.query.lock_version);
  if (!await canEditDocument(req.user,req.params.id)) throw notFound("Documento não encontrado ou sem autorização.");
  const [result] = await pool.execute("UPDATE documentos SET excluido_em=NOW(3),lock_version=lock_version+1 WHERE id=? AND lock_version=? AND excluido_em IS NULL", [req.params.id,version]);
  if (!result.affectedRows) throw conflict(); res.status(204).end();
}));

app.post("/api/documentos/:id/duplicar", authenticate, asyncRoute(async (req, res) => {
  if (!await canReadDocument(req.user,req.params.id)) throw notFound("Documento não encontrado ou sem autorização.");
  const [rows] = await pool.execute("SELECT * FROM documentos WHERE id=?", [req.params.id]); const source=rows[0];
  const id=randomUUID(), title=requireText(req.body?.titulo || `${source.titulo} (cópia)`,"Título");
  await pool.execute("INSERT INTO documentos(id,titulo,conteudo,pasta_id,status,schema_version,autor_id,atualizado_por) VALUES(?,?,?,?, 'rascunho',?,?,?)", [id,title,source.conteudo,source.pasta_id,source.schema_version,req.user.id,req.user.id]);
  const [copy]=await pool.execute("SELECT * FROM documentos WHERE id=?",[id]); res.status(201).json(docRow(copy[0]));
}));

app.get("/api/documentos/:id/versoes", authenticate, asyncRoute(async (req,res)=>{
  if(!await canReadDocument(req.user,req.params.id)) throw notFound("Documento não encontrado ou sem autorização.");
  const [rows]=await pool.execute("SELECT * FROM documento_versoes WHERE documento_id=? ORDER BY numero DESC",[req.params.id]);
  res.json(rows.map(row=>({...row,conteudo:parseJson(row.conteudo),snapshot_acronimos:parseJson(row.snapshot_acronimos)})));
}));

app.get("/api/documentos/:id/permissoes",authenticate,asyncRoute(async(req,res)=>{
  if(req.user.papel!=="admin"&&!await canEditDocument(req.user,req.params.id)) throw notFound("Documento não encontrado ou sem autorização.");
  const [rows]=await pool.execute("SELECT p.usuario_id,u.email,p.permissao FROM documento_permissoes p JOIN usuarios u ON u.id=p.usuario_id WHERE p.documento_id=? ORDER BY u.email",[req.params.id]); res.json(rows);
}));
app.put("/api/documentos/:id/permissoes",authenticate,asyncRoute(async(req,res)=>{
  if(!await canManageDocumentAccess(req.user,req.params.id)) throw notFound("Documento não encontrado ou sem autorização.");
  const entries=Array.isArray(req.body?.usuarios)?req.body.usuarios:[]; if(entries.length>200) throw badRequest("Limite de 200 pessoas por documento.");
  const conn=await pool.getConnection();
  try { await conn.beginTransaction(); await conn.execute("DELETE FROM documento_permissoes WHERE documento_id=?",[req.params.id]);
    for(const entry of entries){
      const role=["leitor","editor","publicador"].includes(entry.permissao)?entry.permissao:"leitor";
      const [users]=await conn.execute("SELECT id FROM usuarios WHERE id=? OR email=? LIMIT 1",[entry.usuario_id||"",String(entry.email||"").toLowerCase()]);
      if(!users[0]) throw badRequest(`Usuário não encontrado: ${entry.email||entry.usuario_id||""}`);
      if(users[0].id!==req.user.id) await conn.execute("INSERT INTO documento_permissoes(documento_id,usuario_id,permissao) VALUES(?,?,?)",[req.params.id,users[0].id,role]);
    }
    await conn.commit(); const [rows]=await pool.execute("SELECT p.usuario_id,u.email,p.permissao FROM documento_permissoes p JOIN usuarios u ON u.id=p.usuario_id WHERE p.documento_id=? ORDER BY u.email",[req.params.id]); res.json(rows);
  } catch(error){await conn.rollback();throw error;} finally{conn.release();}
}));

async function versionAction(req,res,kind) {
  const conn=await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [rows]=await conn.execute("SELECT * FROM documentos WHERE id=? AND excluido_em IS NULL FOR UPDATE",[req.params.id]); const doc=rows[0];
    if(!doc || !await canEditDocument(req.user,req.params.id,conn)) throw notFound("Documento não encontrado ou sem autorização.");
    if(Number(req.body?.lock_version)!==Number(doc.lock_version)) throw conflict();
    if(kind==="publicacao" && !await canPublishDocument(req.user,req.params.id,conn)) throw Object.assign(new Error("Esta conta não pode publicar este caderno."),{status:403});
    const next=Number(doc.versao_atual)+1;
    if(kind==="restauracao") {
      const [target]=await conn.execute("SELECT * FROM documento_versoes WHERE documento_id=? AND numero=?",[req.params.id,Number(req.body.numero)]);
      if(!target[0]) throw notFound("Versão não encontrada.");
      doc.conteudo=target[0].conteudo; doc.titulo=target[0].titulo;
    }
    const type=kind; const cleanContent=safeDocumentContent(parseJson(doc.conteudo));
    const snapshot=await snapshotAndIndexReferences(conn,req.params.id,cleanContent);
    await conn.execute("INSERT INTO documento_versoes(id,documento_id,numero,titulo,conteudo,schema_version,snapshot_acronimos,tipo,motivo,criado_por) VALUES(?,?,?,?,?,?,?,?,?,?)",[randomUUID(),req.params.id,next,doc.titulo,JSON.stringify(cleanContent),doc.schema_version,JSON.stringify(snapshot),type,req.body.motivo||null,req.user.id]);
    await conn.execute("UPDATE documentos SET titulo=?,conteudo=?,status=IF(?='publicacao','publicado',status),versao_atual=?,lock_version=lock_version+1,atualizado_por=? WHERE id=?",[doc.titulo,doc.conteudo,type,next,req.user.id,req.params.id]);
    await conn.commit(); const [updated]=await pool.execute("SELECT * FROM documentos WHERE id=?",[req.params.id]); res.json(docRow(updated[0]));
  } catch(error){await conn.rollback();throw error;} finally{conn.release();}
}
app.post("/api/documentos/:id/checkpoint",authenticate,asyncRoute((req,res)=>versionAction(req,res,"checkpoint")));
app.post("/api/documentos/:id/publicar",authenticate,asyncRoute((req,res)=>versionAction(req,res,"publicacao")));
app.post("/api/documentos/:id/restaurar",authenticate,asyncRoute((req,res)=>versionAction(req,res,"restauracao")));

app.get("/api/acronimos/:id/documentos", authenticate, asyncRoute(async(req,res)=>{
  if(req.user.papel!=="admin") return res.status(403).json({error:"Somente administradores podem consultar dependências."});
  const [rows]=await pool.execute(`SELECT da.documento_id,da.quantidade_ocorrencias,d.id,d.titulo,d.status,d.atualizado_em FROM documento_acronimos da JOIN documentos d ON d.id=da.documento_id WHERE da.acronimo_id=? AND d.excluido_em IS NULL ORDER BY d.atualizado_em DESC`,[req.params.id]);
  res.json(rows.map(r=>({documento_id:r.documento_id,quantidade_ocorrencias:r.quantidade_ocorrencias,documento:{id:r.id,titulo:r.titulo,status:r.status,atualizado_em:r.atualizado_em}})));
}));

app.post("/api/documentos/:id/anexos",authenticate,asyncRoute(async(req,res,next)=>{
  if(!await canEditDocument(req.user,req.params.id)) throw notFound("Documento não encontrado ou sem autorização.");
  upload.single("file")(req,res,async(error)=>{
    if(error) return next(error);
    if(!req.file) return res.status(400).json({error:"Envie imagem PNG, JPEG, WebP ou GIF de até 10 MB."});
    try {
      const bytes=readFileSync(req.file.path);
      const signatureOk = req.file.mimetype === "image/png" ? bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
        : req.file.mimetype === "image/jpeg" ? bytes[0]===255&&bytes[1]===216&&bytes[2]===255
        : req.file.mimetype === "image/gif" ? ["GIF87a","GIF89a"].includes(bytes.subarray(0,6).toString("ascii"))
        : req.file.mimetype === "image/webp" ? bytes.subarray(0,4).toString("ascii")==="RIFF"&&bytes.subarray(8,12).toString("ascii")==="WEBP"
        : false;
      if(!signatureOk){unlinkSync(req.file.path);return res.status(400).json({error:"O conteúdo enviado não corresponde ao formato declarado da imagem."});}
      const id=randomUUID(), sha=createHash("sha256").update(bytes).digest("hex");
      await pool.execute("INSERT INTO documento_anexos(id,documento_id,caminho,tipo,tamanho,sha256,texto_alternativo,legenda,criado_por) VALUES(?,?,?,?,?,?,?,?,?)",[id,req.params.id,req.file.filename,req.file.mimetype,req.file.size,sha,req.body.alt||null,req.body.caption||null,req.user.id]);
      res.status(201).json({id,documento_id:req.params.id,bucket:"private",caminho:id,tipo:req.file.mimetype,tamanho:req.file.size,sha256:sha,texto_alternativo:req.body.alt||null,legenda:req.body.caption||null,criado_por:req.user.id,criado_em:new Date().toISOString(),excluido_em:null});
    } catch(e){next(e);}
  });
}));

app.get("/api/anexos/:id",authenticate,asyncRoute(async(req,res)=>{
  const [rows]=await pool.execute("SELECT a.* FROM documento_anexos a WHERE a.id=? AND a.excluido_em IS NULL",[req.params.id]); const attachment=rows[0];
  if(!attachment || !await canReadDocument(req.user,attachment.documento_id)) throw notFound("Imagem não encontrada ou sem autorização.");
  res.type(attachment.tipo); createReadStream(path.join(uploadDir,attachment.caminho)).pipe(res);
}));

app.use((error,_req,res,_next)=>{
  if(error?.code==="ER_DUP_ENTRY") return res.status(409).json({error:"Já existe um registro com essa sigla ou identificador."});
  if(error?.code==="ER_NO_REFERENCED_ROW_2") return res.status(409).json({error:"O registro referenciado não existe."});
  const status=Number(error.status)||500;
  if(status>=500) console.error("Falha na API:",error.message);
  res.status(status).json({error:status>=500?"Falha interna no servidor.":error.message});
});

const port=Number(process.env.PORT||3000);
app.listen(port, process.env.BIND_HOST || "127.0.0.1", () => {
  console.log(`Localizador MariaDB disponível na porta ${port}.`);
});
