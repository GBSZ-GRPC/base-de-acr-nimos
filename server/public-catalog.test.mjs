import { expect, it } from "vitest";
import { publicCatalogRecord, publicCatalogSummary } from "./public-catalog.js";

it("expõe somente os campos de consulta, inclusive nas definições de caderno", () => {
  const result = publicCatalogRecord({
    id: "a-1",
    acronimo: "TOT",
    descricao: "Descrição pública",
    source_docs_rows: ["registro interno"],
    cadernos: [{ id: "interno", codigo: "09", titulo: "Encargos", versao: "2026.1.0" }],
    definicoes_cadernos: [{
      codigo_caderno: "09",
      formula_latex: "a+b",
      source_docs_rows: ["registro interno"],
      linhas_comando: [{ texto: "Texto público", fonte: "metadado interno" }]
    }]
  });
  expect(result).toEqual({
    id: "a-1",
    acronimo: "TOT",
    descricao: "Descrição pública",
    cadernos: [{ codigo: "09", titulo: "Encargos", versao: "2026.1.0" }],
    definicoes_cadernos: [{
      codigo_caderno: "09",
      formula_latex: "a+b",
      linhas_comando: [{ texto: "Texto público" }]
    }]
  });
});

it("mantém busca e filtros no resumo e reserva as fórmulas para a ficha", () => {
  const summary = publicCatalogSummary({
    id: "a-1",
    acronimo: "TOT",
    descricao: "Descrição",
    cadernos: [],
    texto_linha_comando: "Texto longo da ficha",
    linhas_comando: [{ formula_latex: "a+b" }],
    definicoes_cadernos: [{ codigo_caderno: "09", formula_latex: "x+y" }]
  });
  expect(summary).toEqual({
    id: "a-1", acronimo: "TOT", descricao: "Descrição", tem_formula: true, cadernos: [],
    definicoes_cadernos: [{ codigo_caderno: "09", tem_formula: true }]
  });
});
