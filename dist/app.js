const DATA_URL = "data/acronimos.json";

const state = {
  group: "acronyms",
  records: [],
  catalogAssociations: [],
  filtered: [],
  selected: null,
  search: "",
  filters: { notebook: "", version: "", type: "", category: "", subject: "", es: "", unit: "", dimension: "", formula: "" }
};

const elements = {};
const byId = (id) => document.getElementById(id);
const EMPTY_LABEL = "Não informado no caderno";
const publicConsultation = window.ACRONYM_BACKEND_CONFIG?.publicConsultation === true;
const publicDetails = new Map();
const pendingDetails = new Map();

function normalized(value) {
  return String(value ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
}

function textValue(value, fallback = EMPTY_LABEL) {
  if (value === null || value === undefined || value === "" || value === "n.a.") return fallback;
  return String(value);
}

function esLabel(value) {
  if (value === true) return "Sim";
  if (value === false) return "Não";
  return "Não conferido";
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>'"]/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;"
  })[character]);
}

function highlight(value, query) {
  const safe = escapeHtml(value);
  if (!query) return safe;
  const normalizedQuery = normalized(query);
  const normalizedValue = normalized(value);
  const index = normalizedValue.indexOf(normalizedQuery);
  if (index < 0) return safe;
  const original = String(value);
  return `${escapeHtml(original.slice(0, index))}<mark>${escapeHtml(original.slice(index, index + query.length))}</mark>${escapeHtml(original.slice(index + query.length))}`;
}

function uniqueValues(selector) {
  return [...new Set(state.records.flatMap(selector).filter((value) => value !== null && value !== undefined && String(value).trim() !== ""))]
    .sort((a, b) => String(a).localeCompare(String(b), "pt-BR", { sensitivity: "base" }));
}

function populateSelect(id, values) {
  const select = byId(id);
  values.forEach((value) => {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = value;
    select.append(option);
  });
}

const NOTEBOOK_CODES = {
  "Preço de Liquidação das Diferenças": "00",
  "Medição Física": "01",
  "Medição Contábil": "02"
};

function notebookLabel(notebook) {
  const title = notebook?.titulo || notebook?.title || "";
  const code = notebook?.codigo || NOTEBOOK_CODES[title] || "";
  return [code, title].filter(Boolean).join(" — ");
}

function recordNotebooks(record) {
  if (Array.isArray(record.cadernos) && record.cadernos.length) {
    return record.cadernos.map(notebookLabel).filter(Boolean);
  }
  return record.caderno_origem ? [notebookLabel({ titulo: record.caderno_origem })] : [];
}

function recordVersions(record) {
  const contextual = (record.cadernos ?? []).map((notebook) => notebook.versao).filter(Boolean);
  return [...new Set(contextual.length ? contextual : [record.versao_regra].filter(Boolean))];
}

function decorateRecords(records) {
  const associationsById = new Map();
  state.catalogAssociations.forEach((association) => {
    const current = associationsById.get(association.acronimo_id) ?? [];
    current.push({
      id: association.caderno_id,
      codigo: association.codigo_caderno,
      titulo: association.titulo_caderno,
      versao: association.versao_caderno
    });
    associationsById.set(association.acronimo_id, current);
  });
  return records.map((record) => ({
    ...record,
    cadernos: associationsById.get(record.id) ?? (record.cadernos?.length ? record.cadernos : [{
      id: null,
      codigo: NOTEBOOK_CODES[record.caderno_origem] || null,
      titulo: record.caderno_origem,
      versao: record.versao_regra
    }])
  }));
}

async function loadCatalogAssociations() {
  const client = window.getAcronymSupabaseClient?.();
  if (!client) return [];
  const { data, error } = await client
    .from("api_v1_acronimos_cadernos")
    .select("acronimo_id,caderno_id,codigo_caderno,titulo_caderno,versao_caderno");
  return error ? [] : (data ?? []);
}

function initializeFilters() {
  populateSelect("filter-notebook", uniqueValues(recordNotebooks));
  populateSelect("filter-version", uniqueValues(recordVersions));
  populateSelect("filter-type", uniqueValues((record) => record.tipo));
  populateSelect("filter-category", uniqueValues((record) => record.categoria));
  populateSelect("filter-subject", uniqueValues((record) => record.assunto));
  populateSelect("filter-unit", uniqueValues((record) => record.unidade));
  populateSelect("filter-dimension", uniqueValues((record) => record.dimensoes ?? []));

  const bindings = {
    "filter-notebook": "notebook",
    "filter-version": "version",
    "filter-type": "type",
    "filter-category": "category",
    "filter-subject": "subject",
    "filter-es": "es",
    "filter-unit": "unit",
    "filter-dimension": "dimension",
    "filter-formula": "formula"
  };

  Object.entries(bindings).forEach(([id, key]) => {
    byId(id).addEventListener("change", (event) => {
      state.filters[key] = event.target.value;
      applyFilters();
    });
  });
}

function refreshFilterOptions() {
  const sources = {
    "filter-notebook": uniqueValues(recordNotebooks),
    "filter-version": uniqueValues(recordVersions),
    "filter-type": uniqueValues((record) => record.tipo),
    "filter-category": uniqueValues((record) => record.categoria),
    "filter-subject": uniqueValues((record) => record.assunto),
    "filter-unit": uniqueValues((record) => record.unidade),
    "filter-dimension": uniqueValues((record) => record.dimensoes ?? [])
  };
  Object.entries(sources).forEach(([id, values]) => {
    const select = byId(id);
    const current = select.value;
    [...select.options].slice(1).forEach((option) => option.remove());
    populateSelect(id, values);
    select.value = values.includes(current) ? current : "";
  });
}

function recordSearchText(record) {
  return normalized([
    record.acronimo, record.nome_extenso, record.descricao, record.tipo, record.unidade,
    record.secao_caderno, record.categoria, record.assunto, record.texto_es,
    record.condicional, ...recordNotebooks(record), ...recordVersions(record), ...(record.dimensoes ?? []),
    ...(record.acronimos_usados_equacao ?? record.dependencias ?? [])
  ].join(" "));
}

function matchesFilters(record) {
  if (!window.RecordGroups.matches(record, state.group)) return false;
  const { notebook, version, type, category, subject, es, unit, dimension, formula } = state.filters;
  if (state.search && !recordSearchText(record).includes(normalized(state.search))) return false;
  if (notebook && !recordNotebooks(record).includes(notebook)) return false;
  if (version && !recordVersions(record).includes(version)) return false;
  if (notebook && version && !(record.cadernos ?? []).some((c) => notebookLabel(c) === notebook && c.versao === version)) return false;
  if (type && record.tipo !== type) return false;
  if (category && record.categoria !== category) return false;
  if (subject && record.assunto !== subject) return false;
  if (es === "yes" && record.es !== true) return false;
  if (es === "no" && record.es !== false) return false;
  if (es === "unknown" && record.es !== null) return false;
  if (unit && record.unidade !== unit) return false;
  if (dimension && !(record.dimensoes ?? []).includes(dimension)) return false;
  const hasFormula = record.tem_formula ?? Boolean(record.formula_latex);
  if (formula === "yes" && !hasFormula) return false;
  if (formula === "no" && hasFormula) return false;
  return true;
}

function recordForContext(record) {
  const { notebook, version } = state.filters;
  // An explicit notebook selects its definition; the unfiltered catalog retains
  // the original canonical record used by existing documents and integrations.
  if (!notebook) return record;
  const contexts = (record.definicoes_cadernos ?? []).filter((d) =>
    notebookLabel({ codigo: d.codigo_caderno, titulo: d.caderno_origem }) === notebook &&
    (!version || d.versao_regra === version));
  if (contexts.length !== 1) return record;
  return { ...record, ...contexts[0], id: record.id, acronimo: record.acronimo, cadernos: record.cadernos };
}

function updateCatalogGroup() {
  document.querySelectorAll("[data-catalog-group]").forEach(button => button.setAttribute("aria-pressed", String(button.dataset.catalogGroup === state.group)));
  const sets = state.group === "sets";
  byId("search").placeholder = sets ? "Buscar conjunto ou descrição" : "Buscar acrônimo ou descrição";
  byId("search").setAttribute("aria-label", sets ? "Buscar conjuntos" : "Buscar acrônimos");
  document.querySelector(".sidebar").setAttribute("aria-label", sets ? "Lista de conjuntos" : "Lista de acrônimos");
  byId("empty-state").querySelector("p").textContent = sets ? "Nenhum conjunto corresponde aos filtros." : "Nenhum acrônimo corresponde aos filtros.";
}
function applyFilters() {
  updateCatalogGroup();
  state.filtered = state.records.map(recordForContext).filter(matchesFilters);
  byId("result-count").textContent = state.filtered.length;
  byId("empty-state").hidden = state.filtered.length > 0;

  state.selected = state.filtered.find((record) => record.id === state.selected?.id) ?? state.filtered[0] ?? null;
  renderList();
  renderDetail();
}

function renderList() {
  const list = byId("acronym-list");
  list.replaceChildren();
  const fragment = document.createDocumentFragment();
  state.filtered.forEach((record) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `acronym-item${state.selected?.id === record.id ? " active" : ""}`;
    button.dataset.id = record.id;
    button.setAttribute("aria-current", state.selected?.id === record.id ? "true" : "false");
    button.innerHTML = `<strong>${highlight(record.acronimo, state.search)}</strong><span>${highlight(record.nome_extenso || record.descricao || EMPTY_LABEL, state.search)}</span>`;
    button.addEventListener("click", () => selectRecord(record.id));
    fragment.append(button);
  });
  list.append(fragment);
}

function selectRecord(id, options = {}) {
  const record = state.filtered.find((item) => item.id === id) ?? state.records.find((item) => item.id === id);
  if (!record) return;
  const group = window.RecordGroups.isSet(recordForContext(record)) ? "sets" : "acronyms";
  if (state.group !== group) { state.group = group; applyFilters(); }
  state.selected = record;
  history.replaceState(null, "", `#${encodeURIComponent(record.acronimo)}`);
  renderList();
  renderDetail();
  document.querySelector(`.acronym-item[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "nearest" });
  if (options.focusDetail) byId("detail").focus();
}

function setText(id, value, fallback) {
  byId(id).textContent = textValue(value, fallback);
}

function renderPills(containerId, values, options = {}) {
  const container = byId(containerId);
  container.replaceChildren();
  const cleanValues = (values ?? []).filter((value) => value !== null && value !== undefined && String(value).trim() !== "");
  if (!cleanValues.length) {
    const span = document.createElement("span");
    span.className = "pill";
    span.textContent = options.emptyLabel ?? EMPTY_LABEL;
    container.append(span);
    return;
  }
  cleanValues.forEach((value) => {
    const element = document.createElement(options.clickable ? "button" : "span");
    if (options.clickable) element.type = "button";
    element.className = "pill";
    element.textContent = value;
    if (options.clickable) element.addEventListener("click", () => selectByAcronym(value));
    container.append(element);
  });
}

function selectByAcronym(acronym) {
  const match = state.records.find((record) => record.acronimo === acronym);
  if (!match) {
    showToast(`O registro ${acronym} não está presente nesta base.`);
    return;
  }
  clearFilters(false);
  selectRecord(match.id, { focusDetail: true });
  byId("dependency-dialog").close();
}

function renderFormula(record) {
  const container = byId("formula-render");
  const sourceWrap = byId("formula-source-wrap");
  const source = byId("formula-source");
  const status = byId("formula-status");
  container.replaceChildren();

  const reviewStatus = textValue(record.status_revisao_formula, "não classificada").replaceAll("_", " ");
  status.textContent = reviewStatus;
  status.classList.toggle("pending", !normalized(reviewStatus).includes("verific"));

  if (!record.formula_latex) {
    container.innerHTML = `<div class="formula-placeholder"><span>∅</span>Este registro não possui uma fórmula própria transcrita. Ele pode ser um dado de entrada, conjunto ou conceito auxiliar.</div>`;
    sourceWrap.hidden = true;
    return;
  }

  sourceWrap.hidden = false;
  source.textContent = record.formula_latex;
  renderRecordFormula(container, record);
}

function normalizedLatex(latex) {
  return String(latex || "").replaceAll("\\bg{FEFEFE}", "").trim();
}

function renderLatexInto(container, latex, fallbackClass = "full-formula-fallback") {
  container.replaceChildren();
  if (!latex) {
    container.innerHTML = `<div class="formula-placeholder"><span>∅</span>Não há fórmula registrada para este acrônimo.</div>`;
    return;
  }
  if (window.katex) {
    try {
      window.katex.render(normalizedLatex(latex), container, { displayMode: true, throwOnError: false, strict: false, trust: false });
      return;
    } catch (error) {
      console.warn("Falha ao renderizar LaTeX na ficha completa", error);
    }
  }
  const fallback = document.createElement("pre");
  fallback.className = fallbackClass;
  fallback.textContent = latex;
  container.append(fallback);
}

function sourceCommandLines(record) {
  return Array.isArray(record.linhas_comando)
    ? record.linhas_comando.filter((line) => line && (line.texto || line.condicional || line.formula_latex))
    : [];
}

function renderFormulaSequence(container, lines) {
  container.replaceChildren();
  const sequence = document.createElement("div");
  sequence.className = "formula-sequence";
  lines.forEach((line) => {
    const step = document.createElement("div");
    step.className = "formula-step";
    if (line.condicional) {
      const condition = document.createElement("p");
      condition.className = "formula-condition";
      condition.textContent = line.condicional;
      step.append(condition);
    }
    const equation = document.createElement("div");
    equation.className = "formula-equation";
    step.append(equation);
    renderLatexInto(equation, line.formula_latex);
    sequence.append(step);
  });
  container.append(sequence);
}

function renderRecordFormula(container, record) {
  const lines = sourceCommandLines(record).filter((line) => line.formula_latex);
  if (lines.length > 1 && lines.some((line) => line.condicional)) {
    renderFormulaSequence(container, lines);
    return;
  }
  renderLatexInto(container, record.formula_latex, "formula-placeholder");
}

function renderCommandSequence(container, record) {
  const lines = sourceCommandLines(record);
  if (!lines.length) {
    const text = document.createElement("p");
    text.className = "full-command-text";
    text.textContent = record.texto_linha_comando || EMPTY_LABEL;
    container.append(text);
    if (record.formula_latex) {
      const formula = document.createElement("div");
      formula.className = "full-formula";
      container.append(formula);
      renderLatexInto(formula, record.formula_latex);
    }
    return;
  }

  const sequence = document.createElement("div");
  sequence.className = "command-sequence";
  lines.forEach((line) => {
    const step = document.createElement("div");
    step.className = "command-step";
    if (line.texto) {
      const text = document.createElement("p");
      text.className = "full-command-text";
      text.textContent = line.texto;
      step.append(text);
    }
    if (line.condicional) {
      const condition = document.createElement("p");
      condition.className = "command-condition";
      condition.textContent = line.condicional;
      step.append(condition);
    }
    if (line.formula_latex) {
      const formula = document.createElement("div");
      formula.className = "full-formula";
      step.append(formula);
      renderLatexInto(formula, line.formula_latex);
    }
    sequence.append(step);
  });
  container.append(sequence);
}

function dimensionsMarkup(record) {
  const dimensions = record.dimensoes ?? [];
  if (!dimensions.length) return `<span class="pill">Sem índice</span>`;
  return dimensions.map((dimension) => `<span class="pill">${escapeHtml(dimension)}</span>`).join("");
}

function relationMarkup(records, emptyLabel) {
  if (!records.length) return `<span class="pill">${escapeHtml(emptyLabel)}</span>`;
  return records.map((record) => `<button class="pill" type="button" data-full-target="${escapeHtml(record.acronimo)}">${escapeHtml(record.acronimo)}</button>`).join("");
}

function glossaryMarkup(record) {
  const dimensions = record.dimensoes ?? [];
  const detail = record.dimensoes_detalhe ?? {};
  const legend = dimensions.map((dimension) => `${dimension}: ${textValue(detail[dimension])}`).join(" · ");
  return `<article class="where-item">
    <div class="where-term">
      <button type="button" data-full-target="${escapeHtml(record.acronimo)}">${escapeHtml(record.acronimo)}</button>
      ${dimensions.length ? `<sub>${dimensions.map(escapeHtml).join(", ")}</sub>` : ""}
    </div>
    <p>${escapeHtml(record.nome_extenso || record.descricao || EMPTY_LABEL)}</p>
    ${legend ? `<div class="dimension-legend">${escapeHtml(legend)}</div>` : ""}
  </article>`;
}

function openFullRecord() {
  const record = state.selected;
  if (!record) return;
  const dependencies = (record.acronimos_usados_equacao ?? record.dependencias ?? [])
    .map((acronym) => state.records.find((item) => item.acronimo === acronym))
    .filter(Boolean);
  const downstream = downstreamFor(record);
  const glossary = [record, ...dependencies];
  const values = Array.isArray(record.valores_possiveis) ? record.valores_possiveis.join(", ") : record.valores_possiveis;
  const pages = (record.paginas_pdf ?? []).map((page) => `p. ${page}`).join(", ");
  const equations = (record.equacao_ids ?? []).join(", ");

  byId("full-record-title").textContent = `${record.acronimo} — ${record.nome_extenso}`;
  byId("full-record-body").innerHTML = `<div class="full-record-container">
    <header class="full-record-identity">
      <div class="detail-kicker"><span>${escapeHtml(record.tipo || "Sem tipo")}</span><span>•</span><span>${escapeHtml(record.id)}</span></div>
      <h4>${escapeHtml(record.acronimo)}</h4>
      <p>${escapeHtml(record.nome_extenso || EMPTY_LABEL)}</p>
    </header>

    <section class="full-section">
      <div class="full-section-heading"><h5>Descrição do acrônimo</h5></div>
      <div class="full-description">${escapeHtml(record.descricao || EMPTY_LABEL)}</div>
    </section>

    <section class="full-section">
      <div class="full-section-heading"><h5>Álgebra renderizada em LaTeX</h5><p>Status: ${escapeHtml(textValue(record.status_revisao_formula, "não classificada").replaceAll("_", " "))}</p></div>
      <div id="full-formula-primary" class="full-formula"></div>
    </section>

    <section class="full-section">
      <div class="full-section-heading"><h5>Características e classificação</h5></div>
      <div class="full-fields-grid">
        <div class="full-field"><span>Dimensões</span><div class="pill-row">${dimensionsMarkup(record)}</div></div>
        <div class="full-field"><span>Unidade de medida</span><strong>${escapeHtml(textValue(record.unidade))}</strong></div>
        <div class="full-field"><span>Valores possíveis</span><strong>${escapeHtml(textValue(values))}</strong></div>
        <div class="full-field"><span>Tipo</span><strong>${escapeHtml(textValue(record.tipo))}</strong></div>
        <div class="full-field"><span>Linha de comando</span><strong>${escapeHtml(textValue(record.numero_linha_comando))}</strong></div>
        <div class="full-field"><span>Versão</span><strong>${escapeHtml(textValue(record.versao_regra))}</strong></div>
        <div class="full-field"><span>A quem se aplica</span><strong>${escapeHtml(textValue(record.categoria))}</strong></div>
        <div class="full-field"><span>Assunto</span><strong>${escapeHtml(textValue(record.assunto))}</strong></div>
        <div class="full-field wide"><span>ES</span><strong>${escapeHtml(esLabel(record.es))}</strong></div>
        <div class="full-field wide"><span>Seção do caderno</span><strong>${escapeHtml(textValue(record.secao_caderno))}</strong></div>
      </div>
    </section>

    <section class="full-section">
      <div class="full-section-heading"><h5>Relacionamentos</h5><p>Os itens são navegáveis.</p></div>
      <div class="full-relations-grid">
        <div class="full-relation-box"><span>Acrônimos utilizados no cálculo</span><div class="dependency-pills">${relationMarkup(dependencies, "Nenhuma dependência registrada")}</div></div>
        <div class="full-relation-box"><span>Onde este acrônimo é usado</span><div class="dependency-pills">${relationMarkup(downstream, "Nenhuma referência inversa registrada")}</div></div>
      </div>
    </section>

    <section class="full-section">
      <div class="full-section-heading"><h5>Linha de Comando Completa</h5><p>Texto, expressão e definições disponíveis na base estruturada.</p></div>
      <div class="full-command">
        <span class="full-command-number">${escapeHtml(textValue(record.numero_linha_comando, "s/n"))}</span>
        <div id="full-command-lines"></div>
      </div>
    </section>

    <section class="full-section">
      <div class="full-section-heading"><h5>Onde:</h5><p>Glossário do resultado e dos acrônimos presentes no cálculo.</p></div>
      <div class="where-list">${glossary.map(glossaryMarkup).join("")}</div>
    </section>

    <section class="full-section">
      <div class="full-section-heading"><h5>Condições e observações</h5></div>
      <div class="full-fields-grid">
        <div class="full-field wide"><span>Condicional do Docs</span><strong>${escapeHtml(textValue(record.condicional))}</strong></div>
        <div class="full-field wide"><span>Texto da ES</span><strong>${escapeHtml(textValue(record.texto_es))}</strong></div>
        <div class="full-field wide"><span>Outras condições de aplicação</span><strong>${escapeHtml(textValue(record.condicoes_aplicacao))}</strong></div>
        <div class="full-field wide"><span>Quadro importante</span><strong>${escapeHtml(textValue(record.texto_quadro_importante))}</strong></div>
      </div>
    </section>

    <section class="full-section">
      <div class="full-section-heading"><h5>Rastreabilidade</h5></div>
      <div class="full-note">Caderno: ${escapeHtml(textValue(record.caderno_origem))}\nPáginas: ${escapeHtml(textValue(pages))}\nEquações vinculadas: ${escapeHtml(textValue(equations))}</div>
    </section>
  </div>`;

  renderRecordFormula(byId("full-formula-primary"), record);
  renderCommandSequence(byId("full-command-lines"), record);
  const dialog = byId("full-record-dialog");
  dialog.showModal();
  byId("full-record-body").scrollTop = 0;
}

function renderContext(record) {
  const contexts = [
    ["Texto da linha de comando", record.texto_linha_comando],
    ["Texto da ES", record.texto_es],
    ["Condicional do Docs", record.condicional],
    ["Condições de aplicação", record.condicoes_aplicacao],
    ["Quadro importante", record.texto_quadro_importante],
    ["Valores possíveis", Array.isArray(record.valores_possiveis) ? record.valores_possiveis.join(", ") : record.valores_possiveis]
  ].filter(([, value]) => value !== null && value !== undefined && String(value).trim() !== "");

  const card = byId("context-card");
  const items = byId("context-items");
  card.hidden = contexts.length === 0;
  items.replaceChildren();
  contexts.forEach(([label, value]) => {
    const item = document.createElement("div");
    item.className = "context-item";
    item.innerHTML = `<strong>${escapeHtml(label)}</strong><p>${escapeHtml(value)}</p>`;
    items.append(item);
  });
}

async function loadPublicDetail(id) {
  if (pendingDetails.has(id)) return;
  const request = (async () => {
    const response = await fetch(`/api/acronimos?id=${encodeURIComponent(id)}`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const [record] = await response.json();
    if (record?.id !== id) throw new Error("Registro indisponível.");
    publicDetails.set(id, record);
  })();
  pendingDetails.set(id, request);
  try {
    await request;
    if (state.selected?.id === id) renderDetail();
  } catch {
    if (state.selected?.id === id) byId("public-detail-status").textContent = "Não foi possível carregar a ficha. Selecione o acrônimo novamente.";
  } finally {
    pendingDetails.delete(id);
  }
}

function renderDetail() {
  const content = byId("detail-content");
  const status = byId("public-detail-status");
  status.hidden = true;
  if (!state.selected) {
    content.hidden = true;
    return;
  }
  if (publicConsultation && !publicDetails.has(state.selected.id)) {
    content.hidden = true;
    status.hidden = false;
    status.textContent = `Carregando a ficha de ${state.selected.acronimo}…`;
    void loadPublicDetail(state.selected.id);
    return;
  }
  if (publicConsultation) state.selected = recordForContext(publicDetails.get(state.selected.id));
  const record = state.selected;
  content.hidden = false;
  setText("detail-type", record.tipo, "Sem tipo");
  setText("detail-id", record.id, "Sem ID");
  setText("detail-acronym", record.acronimo);
  setText("detail-name", record.nome_extenso);
  setText("detail-description", record.descricao);
  setText("detail-unit", record.unidade);
  setText("detail-command", record.numero_linha_comando);
  setText("detail-version", record.versao_regra);
  setText("detail-category", record.categoria);
  setText("detail-subject", record.assunto);
  setText("detail-es", esLabel(record.es));
  setText("detail-section", record.secao_caderno);
  renderPills("detail-dimensions", record.dimensoes, { emptyLabel: "Sem índice" });
  renderPills("detail-dependencies", record.acronimos_usados_equacao ?? record.dependencias, { clickable: true, emptyLabel: "Nenhuma dependência registrada" });
  renderPills("detail-pages", (record.paginas_pdf ?? []).map((page) => `p. ${page}`), { emptyLabel: "Não registrada" });
  renderPills("detail-equations", record.equacao_ids, { emptyLabel: "Nenhuma equação vinculada" });
  renderFormula(record);
  renderContext(record);
  document.title = `${record.acronimo} — Localizador CCEE`;
}

function clearFilters(clearSearch = true) {
  Object.keys(state.filters).forEach((key) => { state.filters[key] = ""; });
  document.querySelectorAll(".filter-control select").forEach((select) => { select.value = ""; });
  if (clearSearch) {
    state.search = "";
    byId("search").value = "";
  }
  applyFilters();
}

function showToast(message) {
  const toast = byId("toast");
  toast.textContent = message;
  toast.classList.add("visible");
  window.clearTimeout(showToast.timeout);
  showToast.timeout = window.setTimeout(() => toast.classList.remove("visible"), 2200);
}

function replaceRecords(records, selectedAcronym = state.selected?.acronimo) {
  state.records = decorateRecords(records).sort((a, b) => a.acronimo.localeCompare(b.acronimo, "pt-BR", { numeric: true }));
  refreshFilterOptions();
  state.selected = state.records.find((record) => record.acronimo === selectedAcronym) ?? state.records[0] ?? null;
  applyFilters();
}

window.AcronymApp = {
  getRecords: () => state.records.map((record) => structuredClone(record)),
  replaceRecords,
  selectByAcronym,
  showToast
};

async function copyText(value, message) {
  try {
    await navigator.clipboard.writeText(value);
    showToast(message);
  } catch {
    showToast("Não foi possível copiar automaticamente.");
  }
}

function downstreamFor(record) {
  return state.records.filter((candidate) => (candidate.dependencias ?? []).includes(record.acronimo));
}

function renderRelationshipList(id, records) {
  const container = byId(id);
  container.replaceChildren();
  if (!records.length) {
    const empty = document.createElement("span");
    empty.className = "relationship-empty";
    empty.textContent = "Nenhum relacionamento direto registrado.";
    container.append(empty);
    return;
  }
  records.forEach((record) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "relationship-item";
    button.innerHTML = `<strong>${escapeHtml(record.acronimo)}</strong><span>${escapeHtml(record.nome_extenso ?? EMPTY_LABEL)}</span>`;
    button.addEventListener("click", () => selectByAcronym(record.acronimo));
    container.append(button);
  });
}

function openDependencyDialog() {
  const record = state.selected;
  if (!record) return;
  byId("dialog-title").textContent = `Rede de ${record.acronimo}`;
  byId("relationship-root").textContent = record.acronimo;
  const upstream = (record.dependencias ?? []).map((acronym) => state.records.find((item) => item.acronimo === acronym)).filter(Boolean);
  renderRelationshipList("upstream-list", upstream);
  renderRelationshipList("downstream-list", downstreamFor(record));
  byId("dependency-dialog").showModal();
}

function bindEvents() {
  document.querySelectorAll("[data-catalog-group]").forEach(button => button.addEventListener("click", () => {
    state.group = button.dataset.catalogGroup;
    clearFilters(true);
  }));
  byId("search").addEventListener("input", (event) => {
    state.search = event.target.value;
    applyFilters();
  });
  byId("reset-filters").addEventListener("click", () => clearFilters(true));
  byId("copy-acronym").addEventListener("click", () => state.selected && copyText(state.selected.acronimo, "Acrônimo copiado."));
  byId("copy-json").addEventListener("click", () => state.selected && copyText(JSON.stringify(state.selected, null, 2), "Registro JSON copiado."));
  byId("open-full-record").addEventListener("click", openFullRecord);
  byId("close-full-record").addEventListener("click", () => byId("full-record-dialog").close());
  byId("full-record-dialog").addEventListener("click", (event) => {
    if (event.target === byId("full-record-dialog")) byId("full-record-dialog").close();
  });
  byId("full-record-body").addEventListener("click", (event) => {
    const target = event.target.closest("[data-full-target]");
    if (!target) return;
    byId("full-record-dialog").close();
    selectByAcronym(target.dataset.fullTarget);
  });
  byId("analyze-dependencies").addEventListener("click", openDependencyDialog);
  byId("close-dialog").addEventListener("click", () => byId("dependency-dialog").close());
  byId("dependency-dialog").addEventListener("click", (event) => {
    if (event.target === byId("dependency-dialog")) byId("dependency-dialog").close();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "/" && document.activeElement?.tagName !== "INPUT" && document.activeElement?.tagName !== "SELECT") {
      event.preventDefault();
      byId("search").focus();
    }
    if ((event.key === "ArrowDown" || event.key === "ArrowUp") && document.activeElement === byId("search") && state.filtered.length) {
      event.preventDefault();
      const currentIndex = Math.max(0, state.filtered.findIndex((item) => item.id === state.selected?.id));
      const delta = event.key === "ArrowDown" ? 1 : -1;
      const nextIndex = Math.min(state.filtered.length - 1, Math.max(0, currentIndex + delta));
      selectRecord(state.filtered[nextIndex].id);
    }
  });
  window.addEventListener("load", () => state.selected && renderFormula(state.selected));
}

async function initialize() {
  try {
    const isMariaDb = window.ACRONYM_BACKEND_CONFIG?.provider === "mariadb";
    const response = await fetch(isMariaDb ? `/api/acronimos${publicConsultation ? "?resumo=1" : ""}` : DATA_URL);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const records = await response.json();
    state.catalogAssociations = isMariaDb ? [] : await loadCatalogAssociations();
    state.records = decorateRecords(records);
    state.records.sort((a, b) => a.acronimo.localeCompare(b.acronimo, "pt-BR", { numeric: true }));
    initializeFilters();
    bindEvents();

    const hashAcronym = decodeURIComponent(location.hash.slice(1));
    state.selected = state.records.find((record) => record.acronimo === hashAcronym) ?? state.records[0] ?? null;
    if (hashAcronym && state.selected) state.group = window.RecordGroups.isSet(state.selected) ? "sets" : "acronyms";
    byId("loading-state").hidden = true;
    applyFilters();
    window.dispatchEvent(new CustomEvent("acronyms:ready", { detail: { count: state.records.length } }));
  } catch (error) {
    console.error(error);
    byId("loading-state").innerHTML = `<p>Não foi possível carregar a base. Verifique o arquivo <code>${DATA_URL}</code>.</p>`;
  }
}

initialize();
