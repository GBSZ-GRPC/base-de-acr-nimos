import { Extension, Node, mergeAttributes, type Extensions } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import Highlight from "@tiptap/extension-highlight";
import Subscript from "@tiptap/extension-subscript";
import Superscript from "@tiptap/extension-superscript";
import TextAlign from "@tiptap/extension-text-align";
import { TextStyleKit } from "@tiptap/extension-text-style";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import { TableKit } from "@tiptap/extension-table";
import Image from "@tiptap/extension-image";
import CharacterCount from "@tiptap/extension-character-count";
import {
  FORMULA_SCHEMA_VERSION,
  formulaWhereEntries,
  parseFormulaJsonAttribute,
  parseFormulaReferences,
  renderCatalogCalculation,
  renderFormulaTemplate,
  renderKatex,
  type FormulaAttributes
} from "./formula";
import type { AcronymRecord } from "./types";
import { sanitizeLinkHref } from "./content";

export const ACRONYM_CACHE_UPDATED_EVENT = "editor:acronym-cache-updated";

export interface EditorExtensionOptions {
  resolveAcronym?: (id: string) => AcronymRecord | null | undefined;
}

const clampIndent = (value: unknown): number => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.min(8, Math.max(0, Math.trunc(parsed))) : 0;
};

export const DocumentStructure = Extension.create({
  name: "documentStructure",
  addGlobalAttributes() {
    return [
      {
        types: ["paragraph", "heading"],
        attributes: {
          anchorId: {
            default: null,
            parseHTML: (element) => element.getAttribute("id"),
            renderHTML: (attributes) => attributes.anchorId ? { id: attributes.anchorId } : {}
          },
          paragraphSpacing: {
            default: null,
            parseHTML: (element) => element.style.marginBottom || null,
            renderHTML: (attributes) => attributes.paragraphSpacing
              ? { style: `margin-bottom: ${attributes.paragraphSpacing}` }
              : {}
          },
          indent: {
            default: 0,
            parseHTML: (element) => clampIndent(element.getAttribute("data-indent")),
            renderHTML: (attributes) => {
              const indent = clampIndent(attributes.indent);
              return indent ? {
                "data-indent": String(indent),
                style: `margin-left: ${indent * 2}rem`
              } : {};
            }
          }
        }
      },
      {
        types: ["orderedList"],
        attributes: {
          listStyle: {
            default: "decimal",
            parseHTML: (element) => element.getAttribute("data-list-style") || "decimal",
            renderHTML: (attributes) => ({ "data-list-style": attributes.listStyle || "decimal" })
          }
        }
      }
    ];
  }
});

export const Callout = Node.create({
  name: "callout",
  group: "block",
  content: "block+",
  defining: true,
  addAttributes() {
    return {
      kind: {
        default: "info",
        parseHTML: (element) => element.getAttribute("data-kind") || "info"
      }
    };
  },
  parseHTML() {
    return [{ tag: "aside[data-callout]" }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["aside", mergeAttributes(HTMLAttributes, {
      "data-callout": "true",
      "data-kind": HTMLAttributes.kind || "info"
    }), 0];
  }
});

export const PageBreak = Node.create({
  name: "pageBreak",
  group: "block",
  atom: true,
  selectable: true,
  parseHTML() {
    return [{ tag: "div[data-page-break]" }];
  },
  renderHTML() {
    return ["div", {
      "data-page-break": "true",
      role: "separator",
      "aria-label": "Quebra de página"
    }, ["span", {}, "Quebra de página"]];
  }
});

const renderAcronymNode = (
  element: HTMLElement,
  acronymId: string,
  indices: string[],
  resolveAcronym?: (id: string) => AcronymRecord | null | undefined
): void => {
  const record = resolveAcronym?.(acronymId);
  element.replaceChildren();
  element.classList.toggle("is-missing", record === null);
  element.classList.toggle("is-loading", record === undefined);
  element.classList.toggle("is-inactive", Boolean(record && !record.active));
  const displayedIndices = record === undefined || record === null ? indices : (record.dimensoes ?? indices);
  const symbol = document.createElement("strong");
  symbol.textContent = record?.acronimo ?? (record === null ? "Referência ausente" : "Carregando…");
  element.append(symbol);
  if (displayedIndices.length) {
    const subscript = document.createElement("sub");
    subscript.textContent = displayedIndices.join(", ");
    element.append(subscript);
  }
  if (record) {
    const details = [record.nome_extenso, record.descricao]
      .filter((value, index, values): value is string => Boolean(value) && values.indexOf(value) === index)
      .join(" — ");
    element.title = `${record.acronimo} — ${details || "Sem descrição"}${record.active ? "" : " (inativo)"}`;
    element.setAttribute("aria-label", element.title);
  } else {
    element.title = record === null
      ? `O acrônimo ${acronymId} não existe mais no catálogo.`
      : `Resolvendo o acrônimo ${acronymId}.`;
    element.setAttribute("aria-label", element.title);
  }
};

export const createAcronymReference = (options: EditorExtensionOptions = {}): Node => Node.create({
  name: "acronymRef",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  draggable: true,
  addAttributes() {
    return {
      acronymId: {
        default: null,
        parseHTML: (element) => element.getAttribute("data-acronym-id")
      },
      occurrenceId: {
        default: null,
        parseHTML: (element) => element.getAttribute("data-occurrence-id")
      },
      indices: {
        default: [],
        parseHTML: (element) => {
          try {
            const parsed = JSON.parse(element.getAttribute("data-indices") || "[]");
            return Array.isArray(parsed) ? parsed.filter((item) => typeof item === "string") : [];
          } catch {
            return [];
          }
        }
      },
      display: {
        default: "symbol",
        parseHTML: (element) => element.getAttribute("data-display") || "symbol"
      }
    };
  },
  parseHTML() {
    return [{ tag: "span[data-acronym-ref]" }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["span", mergeAttributes({
      "data-acronym-ref": "true",
      "data-acronym-id": HTMLAttributes.acronymId,
      "data-occurrence-id": HTMLAttributes.occurrenceId,
      "data-indices": JSON.stringify(HTMLAttributes.indices ?? []),
      "data-display": HTMLAttributes.display ?? "symbol",
      class: "acronym-ref"
    }), "Acrônimo"];
  },
  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement("span");
      dom.className = "acronym-ref";
      dom.setAttribute("data-acronym-ref", "true");
      dom.setAttribute("contenteditable", "false");
      dom.setAttribute("role", "button");
      dom.tabIndex = 0;
      const refresh = (): void => {
        const id = String(node.attrs.acronymId || "");
        dom.dataset.acronymId = id;
        dom.dataset.occurrenceId = String(node.attrs.occurrenceId || "");
        renderAcronymNode(dom, id, Array.isArray(node.attrs.indices) ? node.attrs.indices : [], options.resolveAcronym);
      };
      const onCacheUpdate = (): void => refresh();
      window.addEventListener(ACRONYM_CACHE_UPDATED_EVENT, onCacheUpdate);
      refresh();
      return {
        dom,
        update: (updatedNode) => {
          if (updatedNode.type.name !== "acronymRef") return false;
          node = updatedNode;
          refresh();
          return true;
        },
        destroy: () => window.removeEventListener(ACRONYM_CACHE_UPDATED_EVENT, onCacheUpdate)
      };
    };
  }
});

const formulaAttributes = () => ({
  schemaVersion: {
    default: FORMULA_SCHEMA_VERSION,
    parseHTML: (element: HTMLElement) => Number(element.getAttribute("data-schema-version")) || FORMULA_SCHEMA_VERSION
  },
  formulaId: {
    default: null,
    parseHTML: (element: HTMLElement) => element.getAttribute("data-formula-id")
  },
  template: {
    default: "",
    parseHTML: (element: HTMLElement) => element.getAttribute("data-formula-template") || ""
  },
  refs: {
    default: {},
    parseHTML: (element: HTMLElement) => parseFormulaReferences(
      parseFormulaJsonAttribute(element.getAttribute("data-formula-refs"), {})
    )
  },
  whereOrder: {
    default: [],
    parseHTML: (element: HTMLElement) => parseFormulaJsonAttribute<string[]>(
      element.getAttribute("data-where-order"),
      []
    )
  },
  hiddenRefs: {
    default: [],
    parseHTML: (element: HTMLElement) => parseFormulaJsonAttribute<string[]>(
      element.getAttribute("data-hidden-refs"),
      []
    )
  },
  sourceAcronymId: {
    default: null,
    parseHTML: (element: HTMLElement) => element.getAttribute("data-source-acronym-id")
  }
});

const formulaHtmlAttributes = (attributes: FormulaAttributes, kind: "inline" | "block") => ({
  [`data-formula-${kind}`]: "true",
  "data-formula-ref": "true",
  "data-formula-id": attributes.formulaId,
  "data-schema-version": attributes.schemaVersion ?? FORMULA_SCHEMA_VERSION,
  "data-formula-template": attributes.template ?? "",
  "data-formula-refs": JSON.stringify(attributes.refs ?? {}),
  "data-where-order": JSON.stringify(attributes.whereOrder ?? []),
  "data-hidden-refs": JSON.stringify(attributes.hiddenRefs ?? []),
  "data-source-acronym-id": attributes.sourceAcronymId ?? null,
  class: `formula-node formula-${kind}`
});

const createFormulaReference = (
  name: "formulaInline" | "formulaBlock",
  inline: boolean,
  options: EditorExtensionOptions
): Node => Node.create({
  name,
  group: inline ? "inline" : "block",
  inline,
  atom: true,
  selectable: true,
  draggable: true,
  addAttributes: formulaAttributes,
  parseHTML() {
    return [{ tag: inline ? "span[data-formula-inline]" : "figure[data-formula-block]" }];
  },
  renderHTML({ HTMLAttributes }) {
    const tag = inline ? "span" : "figure";
    return [tag, mergeAttributes(formulaHtmlAttributes(HTMLAttributes as FormulaAttributes, inline ? "inline" : "block")), "Fórmula"];
  },
  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement(inline ? "span" : "figure");
      dom.className = `formula-node formula-${inline ? "inline" : "block"}`;
      dom.setAttribute("data-formula-ref", "true");
      dom.setAttribute(inline ? "data-formula-inline" : "data-formula-block", "true");
      dom.setAttribute("contenteditable", "false");
      dom.setAttribute("role", "button");
      dom.setAttribute("aria-label", inline ? "Fórmula inline. Clique para editar." : "Fórmula em bloco. Clique para editar.");
      dom.tabIndex = 0;

      const refresh = (): void => {
        const attributes = node.attrs as FormulaAttributes;
        dom.dataset.formulaId = attributes.formulaId || "";
        dom.replaceChildren();
        const source = attributes.sourceAcronymId
          ? options.resolveAcronym?.(attributes.sourceAcronymId)
          : null;
        if (source && !inline) {
          const calculation = document.createElement("div");
          calculation.className = "formula-catalog-calculation";
          renderCatalogCalculation(calculation, source);
          dom.append(calculation);
          dom.classList.remove("is-missing");
        } else {
          const output = document.createElement(inline ? "span" : "div");
          output.className = "formula-output";
          const rendered = renderFormulaTemplate(attributes, (id) => options.resolveAcronym?.(id));
          dom.classList.toggle(
            "is-missing",
            Boolean(attributes.sourceAcronymId && !source)
              || rendered.unresolvedAcronymIds.length > 0
              || rendered.missingAliases.length > 0
          );
          try {
            renderKatex(output, rendered.latex || "\\text{Fórmula vazia}", !inline);
          } catch (error) {
            output.classList.add("formula-output-error");
            output.textContent = error instanceof Error ? error.message : "Não foi possível renderizar a fórmula.";
          }
          dom.append(output);
        }

        if (!inline) {
          const entries = formulaWhereEntries(attributes, (id) => options.resolveAcronym?.(id));
          if (entries.length) {
            const where = document.createElement("section");
            where.className = "formula-where";
            const title = document.createElement("h4");
            title.textContent = "Onde:";
            const list = document.createElement("ul");
            for (const entry of entries) {
              const item = document.createElement("li");
              const symbol = document.createElement("strong");
              symbol.textContent = entry.record?.acronimo ?? "Referência ausente";
              item.append(symbol);
              if (entry.indices.length) {
                const indices = document.createElement("code");
                indices.textContent = entry.indices.join(", ");
                item.append(indices);
              }
              const description = document.createElement("span");
              description.textContent = `: ${entry.record?.descricao || entry.record?.nome_extenso || "Sem descrição cadastrada."}`;
              item.append(description);
              if (entry.record && !entry.record.active) item.classList.add("is-inactive");
              if (entry.record === null) item.classList.add("is-missing");
              list.append(item);
            }
            where.append(title, list);
            dom.append(where);
          }
        }
      };
      const onCacheUpdate = (): void => refresh();
      window.addEventListener(ACRONYM_CACHE_UPDATED_EVENT, onCacheUpdate);
      refresh();
      return {
        dom,
        update: (updatedNode) => {
          if (updatedNode.type.name !== name) return false;
          node = updatedNode;
          refresh();
          return true;
        },
        destroy: () => window.removeEventListener(ACRONYM_CACHE_UPDATED_EVENT, onCacheUpdate)
      };
    };
  }
});

export const createFormulaInline = (options: EditorExtensionOptions = {}): Node => createFormulaReference("formulaInline", true, options);
export const createFormulaBlock = (options: EditorExtensionOptions = {}): Node => createFormulaReference("formulaBlock", false, options);

export const DocumentImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      storagePath: {
        default: null,
        parseHTML: (element) => element.getAttribute("data-storage-path")
      },
      caption: {
        default: null,
        parseHTML: (element) => element.closest("figure")?.querySelector("figcaption")?.textContent || null
      },
      align: {
        default: "center",
        parseHTML: (element) => element.closest("figure")?.getAttribute("data-align") || "center"
      }
    };
  },
  renderHTML({ HTMLAttributes }) {
    const { caption, align, storagePath, ...imageAttributes } = HTMLAttributes;
    const figureAttributes: Record<string, string> = {
      "data-document-image": "true",
      "data-align": align || "center"
    };
    if (storagePath) figureAttributes["data-storage-path"] = storagePath;
    const children: unknown[] = [
      "figure",
      figureAttributes,
      ["img", mergeAttributes(this.options.HTMLAttributes, imageAttributes, {
        "data-storage-path": storagePath || undefined
      })]
    ];
    if (caption) children.push(["figcaption", {}, String(caption)]);
    return children as never;
  }
}).configure({
  allowBase64: false,
  resize: {
    enabled: true,
    directions: ["left", "right", "top-left", "top-right", "bottom-left", "bottom-right"],
    minWidth: 120,
    minHeight: 80,
    alwaysPreserveAspectRatio: true
  }
});

export const createEditorExtensions = (options: EditorExtensionOptions = {}): Extensions => [
  StarterKit.configure({
    link: {
      openOnClick: false,
      autolink: true,
      defaultProtocol: "https",
      isAllowedUri: (url) => sanitizeLinkHref(url) !== null
    }
  }),
  TextStyleKit.configure({
    lineHeight: { types: ["textStyle"] }
  }),
  Highlight.configure({ multicolor: true }),
  Subscript,
  Superscript,
  TextAlign.configure({ types: ["heading", "paragraph"] }),
  TaskList,
  TaskItem.configure({ nested: true }),
  TableKit.configure({
    table: {
      resizable: true,
      renderWrapper: true,
      allowTableNodeSelection: true
    }
  }),
  DocumentStructure,
  Callout,
  PageBreak,
  createAcronymReference(options),
  createFormulaInline(options),
  createFormulaBlock(options),
  DocumentImage,
  CharacterCount
];

