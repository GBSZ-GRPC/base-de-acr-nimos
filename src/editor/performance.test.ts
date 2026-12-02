import { Editor, type JSONContent } from "@tiptap/core";
import { afterEach, describe, expect, it } from "vitest";
import { collectAcronymReferences } from "./content";
import { createEditorExtensions } from "./extensions";
import type { AcronymRecord } from "./types";

let editor: Editor | null = null;
afterEach(() => editor?.destroy());

describe("desempenho de documentos extensos", () => {
  it("abre muitos blocos e fórmula longa dentro do orçamento de regressão", () => {
    const catalog = new Map<string, AcronymRecord>();
    for (let index = 0; index < 120; index += 1) {
      catalog.set(`acr-${index}`, {
        id: `acr-${index}`,
        acronimo: `ACR_${index}`,
        descricao: `Acrônimo de desempenho ${index}`,
        dimensoes: ["a", "s", "j"],
        active: true,
        updated_at: "2026-10-25T00:00:00Z"
      });
    }
    const paragraphs: JSONContent[] = Array.from({ length: 120 }, (_, paragraph) => ({
      type: "paragraph",
      content: Array.from({ length: 5 }, (_, offset) => ({
        type: "acronymRef",
        attrs: {
          acronymId: `acr-${(paragraph * 5 + offset) % 120}`,
          occurrenceId: `oc-${paragraph}-${offset}`,
          indices: ["a", "s", "j"],
          display: "symbol"
        }
      }))
    }));
    const refs = Object.fromEntries(Array.from({ length: 80 }, (_, index) => [
      `v${index}`,
      { acronymId: `acr-${index}`, indices: ["a", "s", "j"] }
    ]));
    const content: JSONContent = {
      type: "doc",
      content: [...paragraphs, {
        type: "formulaBlock",
        attrs: {
          schemaVersion: 1,
          formulaId: "formula-longa",
          template: Array.from({ length: 80 }, (_, index) => `{{v${index}}}`).join(" + "),
          refs,
          whereOrder: Object.keys(refs),
          hiddenRefs: []
        }
      }]
    };

    const started = performance.now();
    editor = new Editor({
      element: document.createElement("div"),
      editable: false,
      extensions: createEditorExtensions({ resolveAcronym: (id) => catalog.get(id) ?? null }),
      content
    });
    const elapsed = performance.now() - started;
    expect(collectAcronymReferences(content)).toHaveLength(120);
    expect(editor.getJSON().content).toHaveLength(121);
    expect(elapsed).toBeLessThan(4_000);
  }, 10_000);
});
