import { Editor } from "@tiptap/core";
import { afterEach, describe, expect, it } from "vitest";
import { collectAcronymReferences } from "./content";
import { createEditorExtensions } from "./extensions";
import { formulaWhereEntries, renderFormulaTemplate } from "./formula";
import { ITEM32_DOCUMENT, ITEM32_FORMULA, ITEM32_INTRO, resolveItem32Acronym } from "./item32Fixture";

let editor: Editor | null = null;
afterEach(() => editor?.destroy());

describe("prova ponta a ponta do item 32", () => {
  it("contém texto, somatório condicionado, oito referências e Onde automático", () => {
    const rendered = renderFormulaTemplate(ITEM32_FORMULA, resolveItem32Acronym);
    expect(ITEM32_INTRO).toContain("32. O Total de Consumo do Agente");
    expect(rendered.latex).toContain(String.raw`\sum_{\substack{C \in s \\ C \in a}}`);
    expect(collectAcronymReferences(ITEM32_DOCUMENT)).toHaveLength(8);
    expect(formulaWhereEntries(ITEM32_FORMULA, resolveItem32Acronym)).toHaveLength(8);

    const element = document.createElement("div");
    editor = new Editor({
      element,
      editable: false,
      extensions: createEditorExtensions({ resolveAcronym: resolveItem32Acronym }),
      content: ITEM32_DOCUMENT
    });
    expect(element.textContent).toContain("Total de Consumo do Agente");
    expect(element.querySelectorAll(".formula-where li")).toHaveLength(8);
    expect(element.querySelector(".formula-output .katex-display")).not.toBeNull();
  });
});
