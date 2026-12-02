import { describe, expect, it } from "vitest";
import { canonicalizeDocument, collectAcronymReferences, countText, findTextOffsets, hydrateDocumentImages, normalizeAnchor, sanitizeLinkHref, sanitizePastedHtml } from "./content";

describe("conteúdo estruturado da Etapa 2", () => {
  it("mantém o caminho da imagem e remove URL assinada do JSON canônico", async () => {
    const source = {
      type: "doc",
      content: [{
        type: "image",
        attrs: {
          storagePath: "doc/user/imagem.png",
          src: "https://exemplo.supabase.co/signed?token=segredo",
          alt: "Diagrama"
        }
      }]
    };

    const canonical = canonicalizeDocument(source);
    expect(canonical.content?.[0]?.attrs).toMatchObject({ storagePath: "doc/user/imagem.png", src: null });
    expect(source.content[0]?.attrs.src).toContain("token=segredo");

    const hydrated = await hydrateDocumentImages(canonical, async (path) => `https://signed/${path}`);
    expect(hydrated.content?.[0]?.attrs?.src).toBe("https://signed/doc/user/imagem.png");
  });

  it("calcula estatísticas, offsets e âncoras em pt-BR", () => {
    const content = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Energia elétrica no Brasil" }] }] };
    expect(countText(content)).toEqual({ words: 4, characters: 26 });
    expect(findTextOffsets("Teste teste TESTE", "teste")).toEqual([0, 6, 12]);
    expect(normalizeAnchor("Seção 2 — Medição Contábil")).toBe("secao-2-medicao-contabil");
  });

  it("extrai IDs de acrônimos sem depender do texto visível", () => {
    const content = {
      type: "doc",
      content: [{
        type: "paragraph",
        content: [
          { type: "acronymRef", attrs: { acronymId: "acr-a", occurrenceId: "1", indices: ["j"], display: "symbol" } },
          { type: "text", text: " e " },
          { type: "acronymRef", attrs: { acronymId: "acr-a", occurrenceId: "2", indices: ["j"], display: "symbol" } },
          { type: "acronymRef", attrs: { acronymId: "acr-b", occurrenceId: "3", indices: [], display: "symbol" } }
        ]
      }]
    };
    expect(collectAcronymReferences(content)).toEqual([
      { acronymId: "acr-a", occurrences: 2 },
      { acronymId: "acr-b", occurrences: 1 }
    ]);
  });

  it("inclui refs estruturadas de fórmulas sem analisar a string LaTeX", () => {
    const content = {
      type: "doc",
      content: [{
        type: "formulaBlock",
        attrs: {
          formulaId: "formula-1",
          template: "{{resultado}} = ACR_TEXTO_SOLTO + {{entrada}}",
          refs: {
            resultado: { acronymId: "acr-resultado", indices: ["j"] },
            entrada: { acronymId: "acr-entrada", indices: ["c", "j"] }
          },
          whereOrder: ["resultado", "entrada"],
          hiddenRefs: []
        }
      }]
    };
    expect(collectAcronymReferences(content)).toEqual([
      { acronymId: "acr-entrada", occurrences: 1 },
      { acronymId: "acr-resultado", occurrences: 1 }
    ]);
  });

  it("remove HTML sujo do Word/web e preserva blocos estruturados copiados", () => {
    const html = `<!--StartFragment--><p class="MsoNormal" style="margin:0" onclick="alert(1)"><b>Texto</b><script>alert(1)</script><a href="javascript:alert(1)" target="_blank">ruim</a><span data-acronym-ref="true" data-acronym-id="acr-a" data-indices='["j"]' data-occurrence-id="oc-1" data-display="symbol">ACR</span><figure data-formula-block="true" data-source-acronym-id="acr-origem">Fórmula</figure></p>`;
    const clean = sanitizePastedHtml(html);
    expect(clean).toContain("<b>Texto</b>");
    expect(clean).toContain('data-acronym-id="acr-a"');
    expect(clean).toContain('data-source-acronym-id="acr-origem"');
    expect(clean).not.toMatch(/script|onclick|style=|class=|javascript:|target=/i);
  });

  it("aceita somente links seguros, relativos ou internos", () => {
    expect(sanitizeLinkHref("https://ccee.org.br/regras")).toBe("https://ccee.org.br/regras");
    expect(sanitizeLinkHref("mailto:equipe@ccee.org.br")).toBe("mailto:equipe@ccee.org.br");
    expect(sanitizeLinkHref("#item-32")).toBe("#item-32");
    expect(sanitizeLinkHref("?view=documents")).toBe("?view=documents");
    expect(sanitizeLinkHref("javascript:alert(1)")).toBeNull();
    expect(sanitizeLinkHref("data:text/html,ataque")).toBeNull();
    expect(sanitizeLinkHref("https://usuario:senha@exemplo.com")).toBeNull();
  });
});

