import { Editor } from "@tiptap/core";
import { afterEach, describe, expect, it } from "vitest";
import { ACRONYM_CACHE_UPDATED_EVENT, createEditorExtensions } from "./extensions";
import type { AcronymRecord } from "./types";

let editor: Editor | null = null;

afterEach(() => {
  editor?.destroy();
  editor = null;
});

const makeEditor = (): Editor => {
  editor = new Editor({
    element: document.createElement("div"),
    extensions: createEditorExtensions(),
    content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Texto técnico" }] }] }
  });
  editor.commands.selectAll();
  return editor;
};

describe("comandos principais do editor rico", () => {
  it("persiste marcas, fonte, tamanho, cores e subscrito", () => {
    const instance = makeEditor();
    instance.chain().toggleBold().toggleUnderline().setFontFamily("Georgia").setFontSize("14pt").setColor("#145c9e").setHighlight({ color: "#fff3a3" }).toggleSubscript().run();
    const marks = instance.getJSON().content?.[0]?.content?.[0]?.marks ?? [];
    expect(marks.map((mark) => mark.type)).toEqual(expect.arrayContaining(["bold", "underline", "textStyle", "highlight", "subscript"]));
    expect(marks.find((mark) => mark.type === "textStyle")?.attrs).toMatchObject({ fontFamily: "Georgia", fontSize: "14pt", color: "#145c9e" });
  });

  it("cria títulos alinhados, tabelas, callout e quebra de página", () => {
    const instance = makeEditor();
    instance.chain().setHeading({ level: 2 }).setTextAlign("center").updateAttributes("heading", { anchorId: "secao-teste" }).run();
    expect(instance.getJSON().content?.[0]).toMatchObject({ type: "heading", attrs: { level: 2, textAlign: "center", anchorId: "secao-teste" } });

    instance.chain().focus("end").insertTable({ rows: 2, cols: 2, withHeaderRow: true }).run();
    expect(instance.getJSON().content?.some((node) => node.type === "table")).toBe(true);

    instance.chain().focus("end").insertContent({ type: "pageBreak" }).run();
    instance.chain().focus("end").insertContent({ type: "callout", content: [{ type: "paragraph" }] }).run();
    const types = instance.getJSON().content?.map((node) => node.type);
    expect(types).toEqual(expect.arrayContaining(["callout", "pageBreak"]));
  });

  it("serializa imagens persistidas com legenda, alinhamento e caminho do Storage", () => {
    const instance = makeEditor();
    instance.commands.setContent({
      type: "doc",
      content: [{
        type: "image",
        attrs: {
          src: "https://exemplo.invalid/imagem-assinada.png",
          storagePath: "documento/usuario/imagem.png",
          alt: "Diagrama de medição",
          caption: "Figura 1 — Diagrama de medição",
          align: "right",
          width: 480
        }
      }]
    });

    const html = instance.getHTML();
    expect(html).toContain('data-document-image="true"');
    expect(html).toContain('data-storage-path="documento/usuario/imagem.png"');
    expect(html).toContain('data-align="right"');
    expect(html).toContain("Figura 1 — Diagrama de medição");
  });

  it("trata a referência de acrônimo como átomo sem copiar descrição para o JSON", () => {
    const element = document.createElement("div");
    editor = new Editor({
      element,
      extensions: createEditorExtensions({
        resolveAcronym: () => ({
          id: "acr-mc-tot-p",
          acronimo: "TOT_P",
          nome_extenso: "Total de Perdas",
          descricao: "Diferença entre geração e consumo",
          active: true,
          updated_at: "2026-10-24T00:00:00Z"
        })
      }),
      content: { type: "doc", content: [{ type: "paragraph" }] }
    });
    const instance = editor;
    instance.commands.setContent({
      type: "doc",
      content: [{
        type: "paragraph",
        content: [{
          type: "acronymRef",
          attrs: {
            acronymId: "acr-mc-tot-p",
            occurrenceId: "ocorrencia-1",
            indices: ["j"],
            display: "symbol"
          }
        }]
      }]
    });
    const node = instance.state.doc.firstChild?.firstChild;
    expect(node?.type.spec.atom).toBe(true);
    expect(node?.attrs).toEqual({
      acronymId: "acr-mc-tot-p",
      occurrenceId: "ocorrencia-1",
      indices: ["j"],
      display: "symbol"
    });
    expect(JSON.stringify(instance.getJSON())).not.toContain("Total de Perdas");
    const chip = element.querySelector<HTMLElement>(".acronym-ref");
    expect(chip?.getAttribute("contenteditable")).toBe("false");
    expect(chip?.title).toContain("Total de Perdas — Diferença entre geração e consumo");
  });

  it("renderiza fórmula atômica e atualiza o bloco Onde a partir do catálogo", () => {
    let description = "Consumo reconciliado original";
    const element = document.createElement("div");
    editor = new Editor({
      element,
      extensions: createEditorExtensions({
        resolveAcronym: (id) => id === "acr-rc" ? {
          id,
          acronimo: "RC",
          nome_extenso: "Consumo Reconciliado",
          descricao: description,
          active: true,
          updated_at: "2026-10-24T00:00:00Z"
        } : null
      }),
      content: {
        type: "doc",
        content: [{
          type: "formulaBlock",
          attrs: {
            schemaVersion: 1,
            formulaId: "formula-rc",
            template: "{{consumo}} + 1",
            refs: { consumo: { acronymId: "acr-rc", indices: ["c", "j"] } },
            whereOrder: ["consumo"],
            hiddenRefs: []
          }
        }]
      }
    });

    const instance = editor;
    const formula = instance.state.doc.firstChild;
    expect(formula?.type.spec.atom).toBe(true);
    expect(JSON.stringify(instance.getJSON())).not.toContain(description);
    expect(element.querySelector(".formula-output .katex")).not.toBeNull();
    expect(element.querySelector(".formula-where")?.textContent).toContain("RCc, j: Consumo reconciliado original");

    description = "Descrição alterada na base";
    window.dispatchEvent(new Event(ACRONYM_CACHE_UPDATED_EVENT));
    expect(element.querySelector(".formula-where")?.textContent).toContain("Descrição alterada na base");
  });

  it("renderiza o cálculo completo vinculado com número, texto, fórmula e dependências", () => {
    let commandText = "Texto original da linha de comando.";
    const catalog = new Map<string, AcronymRecord>([
      ["acr-tot-gp", {
        id: "acr-tot-gp",
        acronimo: "TOT_GP",
        descricao: "Geração Total Participante do Rateio de Perdas",
        numero_linha_comando: "2.1",
        texto_linha_comando: commandText,
        formula_latex: String.raw`TOT\_GP_j = \sum_{p \in PPRB} MED\_G\_PRB_{p,j}`,
        active: true,
        updated_at: "2026-10-25T00:00:00Z"
      }],
      ["acr-med-g", {
        id: "acr-med-g",
        acronimo: "MED_G_PRB",
        descricao: "Medição de Geração Não Ajustada",
        active: true,
        updated_at: "2026-10-25T00:00:00Z"
      }]
    ]);
    const element = document.createElement("div");
    editor = new Editor({
      element,
      extensions: createEditorExtensions({ resolveAcronym: (id) => catalog.get(id) ?? null }),
      content: { type: "doc", content: [{
        type: "formulaBlock",
        attrs: {
          schemaVersion: 1,
          formulaId: "formula-completa",
          template: String.raw`TOT\_GP_j = \sum_{p \in PPRB} MED\_G\_PRB_{p,j}`,
          refs: {
            tot_gp: { acronymId: "acr-tot-gp", indices: ["j"] },
            med_g_prb: { acronymId: "acr-med-g", indices: ["p", "j"] }
          },
          whereOrder: ["tot_gp", "med_g_prb"],
          hiddenRefs: [],
          sourceAcronymId: "acr-tot-gp"
        }
      }] }
    });

    expect(element.querySelector(".catalog-command-number")?.textContent).toBe("2.1");
    expect(element.querySelector(".catalog-command-text")?.textContent).toBe(commandText);
    expect(element.querySelector(".catalog-command-formula .katex")).not.toBeNull();
    expect(element.querySelector(".formula-where")?.textContent).toContain("MED_G_PRBp, j: Medição de Geração Não Ajustada");

    commandText = "Texto atualizado no catálogo.";
    catalog.set("acr-tot-gp", { ...catalog.get("acr-tot-gp")!, texto_linha_comando: commandText });
    window.dispatchEvent(new Event(ACRONYM_CACHE_UPDATED_EVENT));
    expect(element.querySelector(".catalog-command-text")?.textContent).toBe(commandText);
  });

  it("reflete renome, descrição, índices e remoção do catálogo no bloco já aberto", () => {
    let current = {
      id: "acr-dinamico",
      acronimo: "SIGLA_ANTIGA",
      nome_extenso: "Nome antigo",
      descricao: "Descrição antiga",
      dimensoes: ["j"],
      active: true,
      updated_at: "2026-10-25T00:00:00Z"
    };
    let removed = false;
    const element = document.createElement("div");
    editor = new Editor({
      element,
      extensions: createEditorExtensions({ resolveAcronym: () => removed ? null : current }),
      content: { type: "doc", content: [{ type: "paragraph", content: [{
        type: "acronymRef",
        attrs: { acronymId: current.id, occurrenceId: "oc-dinamica", indices: ["j"], display: "symbol" }
      }] }] }
    });
    expect(element.querySelector(".acronym-ref")?.textContent).toBe("SIGLA_ANTIGAj");

    current = { ...current, acronimo: "SIGLA_NOVA", descricao: "Descrição atualizada", dimensoes: ["a", "s", "j"] };
    window.dispatchEvent(new Event(ACRONYM_CACHE_UPDATED_EVENT));
    const updated = element.querySelector<HTMLElement>(".acronym-ref");
    expect(updated?.textContent).toBe("SIGLA_NOVAa, s, j");
    expect(updated?.title).toContain("Descrição atualizada");

    removed = true;
    window.dispatchEvent(new Event(ACRONYM_CACHE_UPDATED_EVENT));
    expect(updated?.classList.contains("is-missing")).toBe(true);
    expect(updated?.textContent).toContain("Referência ausente");
  });

  it("copia blocos entre documentos e desfaz/refaz inserção e remoção", () => {
    const source = new Editor({
      element: document.createElement("div"),
      extensions: createEditorExtensions(),
      content: { type: "doc", content: [{ type: "paragraph", content: [{
        type: "acronymRef",
        attrs: { acronymId: "acr-copiado", occurrenceId: "oc-copiada", indices: ["c", "j"], display: "symbol" }
      }] }] }
    });
    const target = makeEditor();
    target.commands.clearContent();
    target.commands.insertContent(source.getHTML());
    expect(target.getJSON().content?.[0]?.content?.[0]).toMatchObject({
      type: "acronymRef",
      attrs: { acronymId: "acr-copiado", occurrenceId: "oc-copiada", indices: ["c", "j"] }
    });
    target.commands.undo();
    expect(JSON.stringify(target.getJSON())).not.toContain("acr-copiado");
    target.commands.redo();
    expect(JSON.stringify(target.getJSON())).toContain("acr-copiado");
    target.commands.selectAll();
    target.commands.deleteSelection();
    expect(JSON.stringify(target.getJSON())).not.toContain("acr-copiado");
    target.commands.undo();
    expect(JSON.stringify(target.getJSON())).toContain("acr-copiado");
    source.destroy();
  });
});

