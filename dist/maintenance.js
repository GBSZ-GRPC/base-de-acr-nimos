(() => {
  const DRAFT_KEY = "ccee-acronimos-maintenance-draft-v1";
  const config = window.ACRONYM_BACKEND_CONFIG || { provider: "local" };
  const maintenanceState = { group: "acronyms", records: [], editingId: null, deleteId: null, client: null, session: null, channel: null, syncing: null };
  const userKey = "ccee-mariadb-user-v1";
  async function apiRequest(url, options = {}) {
    const headers = new Headers(options.headers);
    if (options.body && !(options.body instanceof FormData)) headers.set("Content-Type", "application/json");
    const response = await fetch(url, { ...options, headers, credentials: "same-origin" });
    if (!response.ok) {
      const result = await response.json().catch(() => ({}));
      throw new Error(result.error || `Falha na API (${response.status}).`);
    }
    return response.status === 204 ? null : response.json();
  }
  const $ = (id) => document.getElementById(id);

  function clone(value) { return JSON.parse(JSON.stringify(value)); }
  function clean(value) { return String(value ?? "").trim(); }
  function csv(value) { return clean(value).split(",").map((item) => item.trim()).filter(Boolean); }
  function integerCsv(value) { return csv(value).map(Number).filter(Number.isFinite); }
  function nullable(value) { const result = clean(value); return result || null; }
  function slug(value) { return clean(value).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""); }
  function escapeHtml(value) { return String(value ?? "").replace(/[&<>'"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" })[char]); }

  function isComplete(record) {
    return Boolean(record.acronimo && record.nome_extenso && record.descricao && (record.formula_latex || window.RecordGroups.isSet(record)));
  }

  function readDraft() {
    try { return JSON.parse(localStorage.getItem(DRAFT_KEY) || "null"); } catch { return null; }
  }

  function saveDraft() {
    localStorage.setItem(DRAFT_KEY, JSON.stringify(maintenanceState.records));
  }

  function updateApplication(selectedAcronym) {
    window.AcronymApp.replaceRecords(maintenanceState.records, selectedAcronym);
    renderMaintenance();
  }

  function groupRecords() { return maintenanceState.records.filter(record => window.RecordGroups.matches(record, maintenanceState.group)); }

  function metrics() {
    $("metric-total").textContent = groupRecords().length;
    $("metric-formulas").textContent = groupRecords().filter((record) => record.formula_latex).length;
    $("metric-commands").textContent = groupRecords().filter((record) => record.texto_linha_comando).length;
    $("metric-pending").textContent = groupRecords().filter((record) => !isComplete(record)).length;
  }

  function filteredRecords() {
    const query = clean($("maintenance-search").value).toLowerCase();
    const type = $("maintenance-type").value;
    const status = $("maintenance-status").value;
    return groupRecords().filter((record) => {
      const haystack = [record.acronimo, record.nome_extenso, record.descricao, record.secao_caderno].join(" ").toLowerCase();
      if (query && !haystack.includes(query)) return false;
      if (type && record.tipo !== type) return false;
      if (status === "complete" && !isComplete(record)) return false;
      if (status === "pending" && isComplete(record)) return false;
      return true;
    });
  }

  function renderTypeFilter() {
    const select = $("maintenance-type");
    const current = select.value;
    select.innerHTML = '<option value="">Todos</option>';
    [...new Set(groupRecords().map((record) => record.tipo).filter(Boolean))].sort().forEach((type) => {
      const option = document.createElement("option"); option.value = type; option.textContent = type; select.append(option);
    });
    select.value = current;
  }

  function renderTable() {
    const rows = filteredRecords();
    $("maintenance-count").textContent = rows.length;
    $("maintenance-empty").hidden = rows.length > 0;
    $("maintenance-table-body").innerHTML = rows.map((record) => `
      <tr>
        <td><button class="record-link" type="button" data-view-record="${escapeHtml(record.acronimo)}"><strong>${escapeHtml(record.acronimo)}</strong><small>${escapeHtml(record.id)}</small></button></td>
        <td><strong>${escapeHtml(record.nome_extenso || "Sem nome")}</strong><small>${escapeHtml(record.descricao || "Descrição pendente")}</small></td>
        <td><span class="table-pill">${escapeHtml(record.tipo || "Não informado")}</span></td>
        <td>${escapeHtml(record.versao_regra || "—")}</td>
        <td><span class="record-status ${isComplete(record) ? "complete" : "pending"}">${isComplete(record) ? "Completo" : "Pendente"}</span></td>
        <td class="row-actions"><button type="button" data-edit-record="${escapeHtml(record.id)}" title="Editar">Editar</button><button class="delete-row" type="button" data-delete-record="${escapeHtml(record.id)}" title="Remover">Remover</button></td>
      </tr>`).join("");
  }

  function renderMaintenance() {
    const sets = maintenanceState.group === "sets";
    document.querySelectorAll("[data-maintenance-group]").forEach(button => button.setAttribute("aria-pressed", String(button.dataset.maintenanceGroup === maintenanceState.group)));
    $("maintenance-heading").textContent = sets ? "Manutenção dos conjuntos" : "Manutenção dos acrônimos";
    $("maintenance-symbol-heading").textContent = sets ? "Conjunto" : "Acrônimo";
    $("new-acronym").textContent = sets ? "+ Novo conjunto" : "+ Novo acrônimo";
    $("maintenance-search").placeholder = sets ? "Conjunto, descrição, seção…" : "Acrônimo, descrição, seção…";
    metrics(); renderTypeFilter(); renderTable();
  }

  function setView(view) {
    document.querySelectorAll(".app-tab").forEach((tab) => {
      const active = tab.dataset.view === view;
      tab.classList.toggle("active", active);
      tab.toggleAttribute("aria-current", active);
    });
    $("catalog-view").hidden = view !== "catalog";
    $("maintenance-view").hidden = view !== "maintenance";
    document.body.classList.toggle("maintenance-mode", view === "maintenance");
    if (view === "maintenance") { renderMaintenance(); document.title = "Manutenção — Localizador CCEE"; }
    else if (window.AcronymApp.getRecords().length) { document.title = `${window.AcronymApp.getRecords()[0].caderno_origem || "CCEE"} — Localizador de Acrônimos`; }
  }

  function fillForm(record) {
    const form = $("acronym-form");
    const value = (name, data) => { const field = form.elements.namedItem(name); if (field) field.value = data ?? ""; };
    value("acronimo", record?.acronimo);
    value("nome_extenso", record?.nome_extenso);
    value("descricao", record?.descricao);
    value("tipo", record?.tipo || (maintenanceState.group === "sets" ? "Conjunto" : "Calculado"));
    value("versao_regra", record?.versao_regra || "2026.1.0");
    value("unidade", record?.unidade);
    value("dimensoes", (record?.dimensoes || []).join(", "));
    value("texto_linha_comando", record?.texto_linha_comando);
    value("formula_latex", record?.formula_latex);
    value("condicional", record?.condicional);
    value("numero_linha_comando", record?.numero_linha_comando);
    value("status_revisao_formula", record?.status_revisao_formula || "pendente");
    value("linhas_comando", record?.linhas_comando?.length ? JSON.stringify(record.linhas_comando, null, 2) : "");
    value("categoria", record?.categoria || (!record && maintenanceState.group === "sets" ? "Conjunto" : ""));
    value("assunto", record?.assunto);
    value("fornecedor_dado", record?.fornecedor_dado);
    value("es", record?.es === true ? "true" : record?.es === false ? "false" : "");
    value("caderno_origem", record?.caderno_origem || "Medição Contábil");
    value("secao_caderno", record?.secao_caderno);
    value("paginas_pdf", (record?.paginas_pdf || []).join(", "));
    value("equacao_ids", (record?.equacao_ids || []).join(", "));
    value("dependencias", (record?.acronimos_usados_equacao || record?.dependencias || []).join(", "));
    value("condicoes_aplicacao", record?.condicoes_aplicacao);
    value("texto_es", record?.texto_es);
    value("texto_quadro_importante", record?.texto_quadro_importante);
    value("valores_possiveis", record?.valores_possiveis);
  }

  function openEditor(record = null) {
    maintenanceState.editingId = record?.id || null;
    $("editor-title").textContent = record ? `Editar ${record.acronimo}` : (maintenanceState.group === "sets" ? "Novo conjunto" : "Novo acrônimo");
    $("editor-feedback").textContent = "";
    fillForm(record);
    $("acronym-editor-dialog").showModal();
  }

  function formRecord() {
    const data = new FormData($("acronym-form"));
    const original = maintenanceState.records.find((item) => item.id === maintenanceState.editingId) || {};
    let lines = [];
    if (clean(data.get("linhas_comando"))) {
      lines = JSON.parse(data.get("linhas_comando"));
      if (!Array.isArray(lines)) throw new Error("As linhas estruturadas precisam ser uma lista JSON.");
    }
    const acronym = clean(data.get("acronimo")).toUpperCase();
    const version = clean(data.get("versao_regra")) || "2026.1.0";
    const dependencies = csv(data.get("dependencias"));
    return {
      ...original,
      id: original.id || `acr-mc-${slug(version)}-${slug(acronym)}`,
      acronimo: acronym,
      nome_extenso: clean(data.get("nome_extenso")),
      descricao: nullable(data.get("descricao")),
      tipo: nullable(data.get("tipo")),
      versao_regra: version,
      unidade: nullable(data.get("unidade")),
      dimensoes: csv(data.get("dimensoes")),
      dimensoes_detalhe: original.dimensoes_detalhe || {},
      texto_linha_comando: nullable(data.get("texto_linha_comando")),
      formula_latex: nullable(data.get("formula_latex")),
      condicional: nullable(data.get("condicional")),
      numero_linha_comando: clean(data.get("numero_linha_comando")) ? Number(data.get("numero_linha_comando")) : null,
      status_revisao_formula: nullable(data.get("status_revisao_formula")),
      linhas_comando: lines,
      categoria: nullable(data.get("categoria")),
      assunto: nullable(data.get("assunto")),
      fornecedor_dado: nullable(data.get("fornecedor_dado")),
      es: data.get("es") === "true" ? true : data.get("es") === "false" ? false : null,
      caderno_origem: clean(data.get("caderno_origem")) || "Medição Contábil",
      secao_caderno: nullable(data.get("secao_caderno")),
      paginas_pdf: integerCsv(data.get("paginas_pdf")),
      equacao_ids: csv(data.get("equacao_ids")),
      dependencias: dependencies,
      acronimos_usados_equacao: dependencies,
      condicoes_aplicacao: nullable(data.get("condicoes_aplicacao")),
      texto_es: nullable(data.get("texto_es")),
      texto_quadro_importante: nullable(data.get("texto_quadro_importante")),
      valores_possiveis: nullable(data.get("valores_possiveis"))
    };
  }

  async function persistRecord(record) {
    if (config.provider === "mariadb") {
      if (!maintenanceState.session) throw new Error("Entre com uma conta autorizada para salvar.");
      await apiRequest(`/api/acronimos${maintenanceState.editingId ? `/${encodeURIComponent(record.id)}` : ""}`, {
        method: maintenanceState.editingId ? "PUT" : "POST", body: JSON.stringify({ payload: record })
      });
    }
    if (config.provider === "supabase" && maintenanceState.client) {
      if (!maintenanceState.session) throw new Error("Entre com uma conta autorizada para salvar.");
      const { error } = await maintenanceState.client.from(config.table).upsert({ id: record.id, acronimo: record.acronimo, payload: record, active: true });
      if (error) throw error;
    }
    const index = maintenanceState.records.findIndex((item) => item.id === record.id);
    if (index >= 0) maintenanceState.records[index] = record; else maintenanceState.records.push(record);
    if (config.provider === "local") saveDraft();
  }

  async function removeRecord(id) {
    if (config.provider === "mariadb") {
      if (!maintenanceState.session) throw new Error("Entre com uma conta autorizada para inativar.");
      await apiRequest(`/api/acronimos/${encodeURIComponent(id)}`, { method: "DELETE" });
    }
    if (config.provider === "supabase" && maintenanceState.client) {
      if (!maintenanceState.session) throw new Error("Entre com uma conta autorizada para inativar.");
      const { error } = await maintenanceState.client.from(config.table).update({ active: false }).eq("id", id);
      if (error) throw error;
    }
    maintenanceState.records = maintenanceState.records.filter((record) => record.id !== id);
    if (config.provider === "local") saveDraft();
  }

  async function syncRemoteRecords() {
    if (config.provider === "mariadb") {
      if (maintenanceState.syncing) return maintenanceState.syncing;
      maintenanceState.syncing = (async () => {
        maintenanceState.records = await apiRequest("/api/acronimos");
        localStorage.removeItem(DRAFT_KEY);
        updateApplication();
        return true;
      })();
      try { return await maintenanceState.syncing; }
      finally { maintenanceState.syncing = null; }
    }
    if (!maintenanceState.client) return false;
    if (maintenanceState.syncing) return maintenanceState.syncing;
    maintenanceState.syncing = (async () => {
      const { data, error } = await maintenanceState.client
        .from(config.table)
        .select("payload")
        .eq("active", true)
        .order("acronimo", { ascending: true });
      if (error) throw error;
      maintenanceState.records = (data || []).map((row) => row.payload);
      localStorage.removeItem(DRAFT_KEY);
      updateApplication();
      return true;
    })();
    try { return await maintenanceState.syncing; }
    finally { maintenanceState.syncing = null; }
  }

  async function loadRemote() {
    if (config.provider === "mariadb") {
      try {
        let cachedUser = null;
        try { cachedUser = JSON.parse(localStorage.getItem(userKey) || "null"); }
        catch { localStorage.removeItem(userKey); }
        maintenanceState.session = cachedUser;
        if (cachedUser) maintenanceState.session = (await apiRequest("/api/auth/me")).user;
        renderAuth();
        await syncRemoteRecords();
        $("backend-status").className = "backend-status online";
        $("backend-status").textContent = maintenanceState.session ? "MariaDB online • autenticado" : "MariaDB online • somente leitura";
        $("database-setup-card").hidden = true;
        return true;
      } catch (error) {
        localStorage.removeItem(userKey);
        maintenanceState.session = null;
        $("backend-status").className = "backend-status offline";
        $("backend-status").textContent = "MariaDB indisponível";
        throw error;
      }
    }
    if (config.provider !== "supabase" || !config.supabaseUrl || !config.supabasePublishableKey || !window.supabase) return false;
    maintenanceState.client = window.getAcronymSupabaseClient?.()
      || window.supabase.createClient(config.supabaseUrl, config.supabasePublishableKey);
    const { data: sessionData } = await maintenanceState.client.auth.getSession();
    maintenanceState.session = sessionData.session;
    renderAuth();
    await syncRemoteRecords();
    maintenanceState.channel = maintenanceState.client
      .channel("acronimos-catalog-sync")
      .on("postgres_changes", { event: "*", schema: "public", table: config.table }, () => {
        syncRemoteRecords().catch((error) => console.warn("Falha ao sincronizar alteração remota.", error));
      })
      .subscribe();
    $("backend-status").className = "backend-status online";
    $("backend-status").textContent = maintenanceState.session ? "Banco online • autenticado" : "Banco online • somente leitura";
    $("database-setup-card").hidden = true;
    return true;
  }

  function renderAuth(message = "") {
    if (config.provider !== "supabase" && config.provider !== "mariadb") return;
    $("maintenance-auth-card").hidden = false;
    $("auth-form").hidden = Boolean(maintenanceState.session);
    $("sign-out").hidden = !maintenanceState.session;
    $("auth-copy").textContent = message || (maintenanceState.session
      ? `Conectado como ${maintenanceState.session.email || maintenanceState.session.user?.email}. As alterações são gravadas na base MariaDB.`
      : "Entre com seu e-mail e senha para editar a base MariaDB.");
  }

  function exportJson() {
    const blob = new Blob([JSON.stringify(groupRecords(), null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a"); link.href = url; link.download = `${maintenanceState.group === "sets" ? "conjuntos" : "acronimos"}-ccee-${new Date().toISOString().slice(0, 10)}.json`; link.click();
    URL.revokeObjectURL(url);
  }

  function bind() {
    document.querySelectorAll("[data-maintenance-group]").forEach(button => button.addEventListener("click", () => {
      maintenanceState.group = button.dataset.maintenanceGroup;
      $("maintenance-search").value = "";
      $("maintenance-type").value = "";
      $("maintenance-status").value = "";
      renderMaintenance();
    }));
    document.querySelectorAll(".app-tab").forEach((tab) => tab.addEventListener("click", () => setView(tab.dataset.view)));
    $("maintenance-search").addEventListener("input", renderTable);
    $("maintenance-type").addEventListener("change", renderTable);
    $("maintenance-status").addEventListener("change", renderTable);
    $("new-acronym").addEventListener("click", () => openEditor());
    $("export-maintenance").addEventListener("click", exportJson);
    $("auth-form").addEventListener("submit", async (event) => {
      event.preventDefault();
      const email = clean($("auth-email").value);
      if (config.provider === "mariadb") {
        try {
          const result = await apiRequest("/api/auth/login", { method: "POST", body: JSON.stringify({ email, password: $("auth-password").value }) });
          localStorage.setItem(userKey, JSON.stringify(result.user));
          maintenanceState.session = result.user;
          await syncRemoteRecords(); renderAuth();
          $("backend-status").textContent = "MariaDB online • autenticado";
        } catch (error) { renderAuth(error.message || "Não foi possível entrar."); }
        return;
      }
      const { error } = await maintenanceState.client.auth.signInWithOtp({ email, options: { emailRedirectTo: `${location.origin}${location.pathname}?view=maintenance` } });
      renderAuth(error ? error.message : "Enviamos um link de acesso para o e-mail informado.");
    });
    $("sign-out").addEventListener("click", async () => {
      if (config.provider === "mariadb") {
        try { await apiRequest("/api/auth/logout", { method: "POST" }); } catch { /* Token expirado: limpa a sessão local. */ }
        localStorage.removeItem(userKey);
        maintenanceState.session = null; renderAuth("Sessão encerrada.");
        $("backend-status").textContent = "MariaDB online • somente leitura";
        return;
      }
      await maintenanceState.client.auth.signOut();
      maintenanceState.session = null;
      renderAuth("Sessão encerrada.");
      $("backend-status").textContent = "Banco online • somente leitura";
    });
    $("open-connection-info").addEventListener("click", () => $("connection-dialog").showModal());
    $("close-connection").addEventListener("click", () => $("connection-dialog").close());
    $("close-editor").addEventListener("click", () => $("acronym-editor-dialog").close());
    $("cancel-editor").addEventListener("click", () => $("acronym-editor-dialog").close());
    $("cancel-delete").addEventListener("click", () => $("delete-dialog").close());
    $("maintenance-table-body").addEventListener("click", (event) => {
      const view = event.target.closest("[data-view-record]");
      if (view) { setView("catalog"); window.AcronymApp.selectByAcronym(view.dataset.viewRecord); return; }
      const edit = event.target.closest("[data-edit-record]");
      if (edit) { openEditor(maintenanceState.records.find((record) => record.id === edit.dataset.editRecord)); return; }
      const remove = event.target.closest("[data-delete-record]");
      if (remove) {
        maintenanceState.deleteId = remove.dataset.deleteRecord;
        const record = maintenanceState.records.find((item) => item.id === maintenanceState.deleteId);
        $("delete-message").textContent = `O registro ${record?.acronimo || "selecionado"} será inativado. Ele não poderá ser inserido em novos cadernos, mas continuará visível nos documentos existentes.`;
        $("delete-dialog").showModal();
      }
    });
    $("acronym-form").addEventListener("submit", async (event) => {
      event.preventDefault();
      try {
        const record = formRecord();
        if (!maintenanceState.editingId && maintenanceState.records.some((item) => item.acronimo === record.acronimo)) throw new Error("Já existe um registro com esse acrônimo.");
        await persistRecord(record);
        updateApplication(record.acronimo);
        $("acronym-editor-dialog").close();
        window.AcronymApp.showToast(`${record.acronimo} salvo com sucesso.`);
      } catch (error) { $("editor-feedback").textContent = error.message || "Não foi possível salvar."; }
    });
    $("confirm-delete").addEventListener("click", async () => {
      try {
        const record = maintenanceState.records.find((item) => item.id === maintenanceState.deleteId);
        await removeRecord(maintenanceState.deleteId);
        updateApplication();
        $("delete-dialog").close();
        window.AcronymApp.showToast(`${record?.acronimo || "Registro"} inativado.`);
      } catch (error) { window.AcronymApp.showToast(error.message || "Não foi possível inativar."); }
    });
  }

  async function start() {
    const draft = config.provider === "local" ? readDraft() : null;
    maintenanceState.records = draft || window.AcronymApp.getRecords();
    if (draft) window.AcronymApp.replaceRecords(maintenanceState.records);
    try { await loadRemote(); } catch (error) { console.warn("Banco remoto indisponível; usando rascunho local.", error); }
    bind(); renderMaintenance();
    if (new URLSearchParams(location.search).get("view") === "maintenance") setView("maintenance");
    window.addEventListener("focus", () => syncRemoteRecords().catch(() => {}));
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") syncRemoteRecords().catch(() => {});
    });
    if (maintenanceState.client) maintenanceState.client.auth.onAuthStateChange((_event, session) => {
      maintenanceState.session = session;
      renderAuth();
      $("backend-status").textContent = session ? "Banco online • autenticado" : "Banco online • somente leitura";
      syncRemoteRecords().catch(() => {});
    });
  }

  if (window.AcronymApp?.getRecords().length) start();
  else window.addEventListener("acronyms:ready", start, { once: true });
})();
