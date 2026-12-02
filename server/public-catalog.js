const consultationFields = [
  "acronimos_usados_equacao", "assunto", "caderno_origem", "categoria",
  "codigo_caderno", "condicional", "condicoes_aplicacao", "dependencias",
  "descricao", "dimensoes", "equacao_ids", "es", "formula_latex", "nome_extenso",
  "numero_linha_comando", "paginas_pdf", "secao_caderno", "status_revisao_formula",
  "texto_es", "texto_linha_comando", "texto_quadro_importante", "tipo", "unidade",
  "valores_possiveis", "versao_regra"
];

function scalarFields(record, fields) {
  const primitive = (value) => value === null || ["string", "number", "boolean"].includes(typeof value);
  return Object.fromEntries(fields.flatMap((key) => {
    const value = record?.[key];
    if (primitive(value)) return [[key, value]];
    if (Array.isArray(value)) return [[key, value.filter(primitive)]];
    return [];
  }));
}

function publicDefinition(record) {
  return {
    ...scalarFields(record, consultationFields),
    ...(Array.isArray(record.linhas_comando) && {
      linhas_comando: record.linhas_comando.filter(Boolean).map((line) =>
        scalarFields(line, ["numero", "numero_linha_comando", "texto", "condicional", "formula_latex"]))
    }),
    ...(record.dimensoes_detalhe && {
      dimensoes_detalhe: Object.fromEntries(Object.entries(record.dimensoes_detalhe).filter(
        ([name, value]) => /^[\p{L}0-9_-]{1,24}$/u.test(name) && typeof value === "string"))
    })
  };
}

export function publicCatalogRecord(record) {
  return {
    ...publicDefinition(record),
    ...scalarFields(record, ["id", "acronimo"]),
    cadernos: record.cadernos.map((book) => scalarFields(book, ["codigo", "titulo", "versao"])),
    ...(Array.isArray(record.definicoes_cadernos) && {
      definicoes_cadernos: record.definicoes_cadernos.filter(Boolean).map(publicDefinition)
    })
  };
}

function summaryDefinition(record) {
  return {
    ...scalarFields(record, [
      "id", "acronimo", "nome_extenso", "descricao", "tipo", "unidade", "categoria",
      "secao_caderno", "assunto", "es", "dimensoes", "dependencias", "acronimos_usados_equacao",
      "caderno_origem", "codigo_caderno", "versao_regra", "texto_es", "condicional"
    ]),
    tem_formula: Boolean(record.formula_latex || record.linhas_comando?.some?.((line) => line?.formula_latex))
  };
}

export function publicCatalogSummary(record) {
  return {
    ...summaryDefinition(record),
    cadernos: record.cadernos.map((book) => scalarFields(book, ["codigo", "titulo", "versao"])),
    ...(Array.isArray(record.definicoes_cadernos) && {
      definicoes_cadernos: record.definicoes_cadernos.filter(Boolean).map(summaryDefinition)
    })
  };
}
