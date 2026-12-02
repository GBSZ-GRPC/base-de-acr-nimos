import type { JSONContent } from "@tiptap/core";
import { parseFormulaReferences } from "./formula";

const SAFE_LINK_PROTOCOLS = new Set(["http:", "https:", "mailto:", "tel:"]);
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/u;
const PASTE_BLOCKED_ELEMENTS = "script,style,link,meta,iframe,object,embed,form,input,button,textarea,select,svg,math";
const SAFE_PASTE_ATTRIBUTES = new Set([
  "colspan", "rowspan", "checked", "start",
  "data-acronym-ref", "data-acronym-id", "data-occurrence-id", "data-indices", "data-display",
  "data-formula-inline", "data-formula-block", "data-formula-ref", "data-formula-id",
  "data-schema-version", "data-formula-template", "data-formula-refs", "data-where-order", "data-hidden-refs", "data-source-acronym-id",
  "data-page-break", "data-callout", "data-kind", "data-list-style", "data-indent",
  "data-document-image", "data-storage-path", "data-align"
]);

export const sanitizeLinkHref = (value: string): string | null => {
  const href = value.trim();
  if (!href || CONTROL_CHARACTERS.test(href)) return null;
  if (href.startsWith("#") || href.startsWith("?") || (href.startsWith("/") && !href.startsWith("//"))) {
    return href;
  }
  try {
    const parsed = new URL(href);
    if (!SAFE_LINK_PROTOCOLS.has(parsed.protocol)) return null;
    if ((parsed.protocol === "http:" || parsed.protocol === "https:") && (parsed.username || parsed.password)) return null;
    return href;
  } catch {
    return null;
  }
};

/**
 * Normaliza HTML vindo do Word, Google Docs, páginas web e da própria área de
 * transferência. O schema do Tiptap continua sendo a segunda barreira: esta
 * função evita que conteúdo ativo e metadados de origem cheguem até o parser.
 */
export const sanitizePastedHtml = (html: string): string => {
  const parsed = new DOMParser().parseFromString(html, "text/html");
  parsed.querySelectorAll(PASTE_BLOCKED_ELEMENTS).forEach((element) => element.remove());
  const iterator = parsed.createNodeIterator(parsed.body, NodeFilter.SHOW_COMMENT);
  const comments: Comment[] = [];
  let comment: Node | null;
  while ((comment = iterator.nextNode())) comments.push(comment as Comment);
  comments.forEach((node) => node.remove());

  parsed.body.querySelectorAll<HTMLElement>("*").forEach((element) => {
    if (element.tagName === "IMG" && !element.hasAttribute("data-storage-path")) {
      element.remove();
      return;
    }
    for (const attribute of [...element.attributes]) {
      const name = attribute.name.toLocaleLowerCase("pt-BR");
      if (name === "href") {
        const safe = sanitizeLinkHref(attribute.value);
        if (safe) element.setAttribute("href", safe);
        else element.removeAttribute("href");
        continue;
      }
      if (name === "alt" || name === "title" || SAFE_PASTE_ATTRIBUTES.has(name)) continue;
      element.removeAttribute(attribute.name);
    }
    if (element.tagName === "A") element.removeAttribute("target");
    if (element.tagName === "IMG") element.removeAttribute("src");
  });
  return parsed.body.innerHTML;
};

export interface HeadingEntry {
  level: number;
  text: string;
  anchorId: string | null;
  position: number;
}

const cloneNode = (node: JSONContent): JSONContent => {
  const cloned: JSONContent = { ...node };
  if (node.attrs) cloned.attrs = { ...node.attrs };
  if (node.marks) cloned.marks = node.marks.map((mark) => mark.attrs
    ? { ...mark, attrs: { ...mark.attrs } }
    : { ...mark });
  if (node.content) cloned.content = node.content.map(cloneNode);
  return cloned;
};

export const canonicalizeDocument = (content: JSONContent): JSONContent => {
  const cloned = cloneNode(content);
  const visit = (node: JSONContent): void => {
    if (node.type === "image" && typeof node.attrs?.storagePath === "string" && node.attrs.storagePath) {
      node.attrs = { ...node.attrs, src: null };
    }
    node.content?.forEach(visit);
  };
  visit(cloned);
  return cloned;
};

export const hydrateDocumentImages = async (
  content: JSONContent,
  resolveUrl: (path: string) => Promise<string>
): Promise<JSONContent> => {
  const cloned = cloneNode(content);
  const hydrate = async (node: JSONContent): Promise<void> => {
    const path = node.type === "image" && typeof node.attrs?.storagePath === "string"
      ? node.attrs.storagePath
      : "";
    if (path) node.attrs = { ...node.attrs, src: await resolveUrl(path) };
    await Promise.all((node.content ?? []).map(hydrate));
  };
  await hydrate(cloned);
  return cloned;
};

export const textFromContent = (content: JSONContent): string => {
  if (typeof content.text === "string") return content.text;
  return (content.content ?? []).map(textFromContent).join(" ").replace(/\s+/g, " ").trim();
};

export const countText = (content: JSONContent): { words: number; characters: number } => {
  const text = textFromContent(content);
  return {
    words: text ? text.split(/\s+/u).filter(Boolean).length : 0,
    characters: text.length
  };
};

export const normalizeAnchor = (value: string): string => value
  .normalize("NFD")
  .replace(/[\u0300-\u036f]/g, "")
  .toLocaleLowerCase("pt-BR")
  .replace(/[^a-z0-9]+/g, "-")
  .replace(/^-+|-+$/g, "")
  .slice(0, 80);

export const findTextOffsets = (text: string, query: string, matchCase = false): number[] => {
  if (!query) return [];
  const haystack = matchCase ? text : text.toLocaleLowerCase("pt-BR");
  const needle = matchCase ? query : query.toLocaleLowerCase("pt-BR");
  const offsets: number[] = [];
  let cursor = 0;
  while (cursor <= haystack.length - needle.length) {
    const found = haystack.indexOf(needle, cursor);
    if (found < 0) break;
    offsets.push(found);
    cursor = found + Math.max(needle.length, 1);
  }
  return offsets;
};

export interface AcronymReferenceCount {
  acronymId: string;
  occurrences: number;
}

export const collectAcronymReferences = (content: JSONContent): AcronymReferenceCount[] => {
  const counts = new Map<string, number>();
  const visit = (node: JSONContent): void => {
    if (node.type === "acronymRef" && typeof node.attrs?.acronymId === "string" && node.attrs.acronymId) {
      counts.set(node.attrs.acronymId, (counts.get(node.attrs.acronymId) ?? 0) + 1);
    }
    if (node.type === "formulaInline" || node.type === "formulaBlock") {
      for (const reference of Object.values(parseFormulaReferences(node.attrs?.refs))) {
        counts.set(reference.acronymId, (counts.get(reference.acronymId) ?? 0) + 1);
      }
    }
    node.content?.forEach(visit);
  };
  visit(content);
  return [...counts.entries()]
    .map(([acronymId, occurrences]) => ({ acronymId, occurrences }))
    .sort((a, b) => a.acronymId.localeCompare(b.acronymId));
};

