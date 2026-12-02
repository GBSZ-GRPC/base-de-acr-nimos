import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { pool } from "./db.js";

const secret = process.env.APP_JWT_SECRET;
if (!secret || secret.length < 32) throw new Error("APP_JWT_SECRET deve ter pelo menos 32 caracteres.");

export function issueToken(user) {
  return jwt.sign({ sub: user.id, role: user.papel, email: user.email }, secret, { expiresIn: "8h", issuer: "localizador-ccee" });
}

export async function hashPassword(password) {
  if (typeof password !== "string" || password.length < 12 || password.length > 200) {
    throw Object.assign(new Error("A senha deve ter entre 12 e 200 caracteres."), { status: 400 });
  }
  return bcrypt.hash(password, 12);
}

export async function authenticate(req, res, next) {
  try {
    const value = req.cookies?.ccee_session || (() => {
      const match = String(req.headers.cookie || "").match(/(?:^|;\s*)ccee_session=([^;]+)/);
      return match ? decodeURIComponent(match[1]) : "";
    })();
    if (!value) return res.status(401).json({ error: "Autenticação necessária." });
    const claims = jwt.verify(value, secret, { issuer: "localizador-ccee" });
    const [rows] = await pool.execute("SELECT id,email,papel,ativo FROM usuarios WHERE id=? LIMIT 1", [claims.sub]);
    const user = rows[0];
    if (!user || !user.ativo) return res.status(401).json({ error: "Sessão inválida ou usuário desativado." });
    req.user = user;
    next();
  } catch {
    res.status(401).json({ error: "Sessão inválida ou expirada." });
  }
}

export function requireRole(...roles) {
  return (req, res, next) => req.user && roles.includes(req.user.papel)
    ? next()
    : res.status(403).json({ error: "Você não tem permissão para esta operação." });
}
