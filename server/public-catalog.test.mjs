import { expect, it } from "vitest";
import { publicCatalogRecord } from "./public-catalog.js";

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
