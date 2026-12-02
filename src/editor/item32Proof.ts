import { Editor } from "@tiptap/core";
import { createEditorExtensions } from "./extensions";
import { ITEM32_DOCUMENT, resolveItem32Acronym } from "./item32Fixture";

const target = document.getElementById("item32-proof");
if (!target) throw new Error("Área da prova do item 32 não encontrada.");

new Editor({
  element: target,
  editable: false,
  extensions: createEditorExtensions({ resolveAcronym: resolveItem32Acronym }),
  content: ITEM32_DOCUMENT,
  editorProps: { attributes: { "aria-label": "Prova do item 32" } }
});

document.documentElement.dataset.ready = "true";
