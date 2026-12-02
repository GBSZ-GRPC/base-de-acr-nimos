import { describe, expect, it } from "vitest";
import { createPrintDocument, diffDocumentLines, documentLines, snapshotResolver } from "./versioning";
import type { AcronymRecord, DocumentVersionRow } from "./types";

const snapshot: Record<string, AcronymRecord> = {
  "acr-tot-p": {
    id: "acr-tot-p",
    acronimo: "TOT_P",
    nome_extenso: "Total de Perdas",
    descricao: "Registro congelado",
    active: true,
    updated_at: "2026-10-24T18:00:00Z"
  }
};

const version: DocumentVersionRow = {
  id: "11111111-1111-4111-8111-111111111111",
  documento_id: "22222222-2222-4222-8222-222222222222",
  numero: 3,
  titulo: "Caderno de Medição & Balanço",
  conteudo: {
    type: "doc",
    content: [{
      type: "paragraph",
      content: [
        { type: "text", text: "Resultado " },
        { type: "acronymRef", attrs: { acronymId: "acr-tot-p", indices: ["j"] } }
      ]
    }]
  },
  schema_version: 1,
  snapshot_acronimos: snapshot,
  tipo: "publicacao",
  motivo: "Revisão normativa",
  criado_por: null,
  criado_em: "2026-10-24T18:30:00Z"
};

describe("versionamento e exportação", () => {
  it("resolve acrônimos pelo snapshot imutável", () => {
    expect(snapshotResolver(snapshot)("acr-tot-p")?.descricao).toBe("Registro congelado");
    expect(snapshotResolver(snapshot)("ausente")).toBeNull();
    expect(documentLines(version.conteudo, snapshot)).toEqual(["Resultado TOT_P_j"]);
  });

  it("compara blocos do documento sem misturar texto removido e adicionado", () => {
    const after = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "Resultado atualizado" }] },
        { type: "paragraph", content: [{ type: "text", text: "Nova regra" }] }
      ]
    };
    const diff = diffDocumentLines(version.conteudo, after, snapshot, {});
    expect(diff.map((line) => line.kind)).toEqual(["removed", "added", "added"]);
  });

  it("gera uma página A4 identificada e preserva o HTML renderizado", () => {
    const html = createPrintDocument({
      version,
      bodyHtml: '<div class="document-editor"><div class="tiptap"><table><tr><td>Valor</td></tr></table><span class="katex">x</span><img src="imagem.png"></div></div>',
      stylesheetUrl: "https://example.test/styles.css",
      localeDate: "24/10/2026, 15:30"
    });
    expect(html).toContain("@page { size: A4 portrait");
    expect(html).toContain("Versão 3 · Publicação");
    expect(html).toContain("Caderno de Medição &amp; Balanço");
    expect(html).toContain('<span class="katex">x</span>');
    expect(html).toContain("break-inside: avoid");
  });
});
