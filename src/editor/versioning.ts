import type { JSONContent } from "@tiptap/core";
import type { AcronymRecord, DocumentVersionRow } from "./types";

export interface VersionDiffLine {
  kind: "same" | "added" | "removed";
  text: string;
}

const escapeHtml = (value: string): string => value
  .replaceAll("&", "&amp;")
  .replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;")
  .replaceAll("'", "&#39;");

export const snapshotResolver = (
  snapshot: Record<string, AcronymRecord> | null | undefined
): ((id: string) => AcronymRecord | null) => {
  const records = snapshot ?? {};
  return (id: string) => records[id] ?? null;
};

const nodeText = (node: JSONContent, snapshot: Record<string, AcronymRecord>): string => {
  if (typeof node.text === "string") return node.text;
  if (node.type === "acronymRef" && typeof node.attrs?.acronymId === "string") {
    const record = snapshot[node.attrs.acronymId];
    const indices = Array.isArray(node.attrs.indices) ? node.attrs.indices.filter((item) => typeof item === "string") : [];
    return `${record?.acronimo ?? `[${node.attrs.acronymId}]`}${indices.length ? `_${indices.join(",")}` : ""}`;
  }
  if ((node.type === "formulaInline" || node.type === "formulaBlock") && typeof node.attrs?.template === "string") {
    return `[Fórmula: ${node.attrs.template}]`;
  }
  return (node.content ?? []).map((child) => nodeText(child, snapshot)).join("");
};

export const documentLines = (
  content: JSONContent,
  snapshot: Record<string, AcronymRecord> = {}
): string[] => {
  const lines = (content.content ?? []).map((node) => nodeText(node, snapshot).replace(/\s+/gu, " ").trim());
  return lines.filter(Boolean);
};

export const diffDocumentLines = (
  before: JSONContent,
  after: JSONContent,
  beforeSnapshot: Record<string, AcronymRecord> = {},
  afterSnapshot: Record<string, AcronymRecord> = {}
): VersionDiffLine[] => {
  const left = documentLines(before, beforeSnapshot);
  const right = documentLines(after, afterSnapshot);
  const matrix = Array.from({ length: left.length + 1 }, () => Array<number>(right.length + 1).fill(0));
  for (let i = left.length - 1; i >= 0; i -= 1) {
    for (let j = right.length - 1; j >= 0; j -= 1) {
      matrix[i]![j] = left[i] === right[j]
        ? matrix[i + 1]![j + 1]! + 1
        : Math.max(matrix[i + 1]![j]!, matrix[i]![j + 1]!);
    }
  }

  const result: VersionDiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < left.length || j < right.length) {
    if (i < left.length && j < right.length && left[i] === right[j]) {
      result.push({ kind: "same", text: left[i]! });
      i += 1;
      j += 1;
    } else if (j < right.length && (i === left.length || matrix[i]![j + 1]! > matrix[i + 1]![j]!)) {
      result.push({ kind: "added", text: right[j]! });
      j += 1;
    } else {
      result.push({ kind: "removed", text: left[i]! });
      i += 1;
    }
  }
  return result;
};

export const diffHtml = (lines: VersionDiffLine[]): string => lines.map((line) => {
  const tag = line.kind === "added" ? "ins" : line.kind === "removed" ? "del" : "span";
  return `<${tag} class="version-diff-line ${line.kind}">${escapeHtml(line.text)}</${tag}>`;
}).join("");

export interface PrintDocumentInput {
  version: DocumentVersionRow;
  bodyHtml: string;
  stylesheetUrl: string;
  localeDate: string;
}

export const createPrintDocument = ({
  version,
  bodyHtml,
  stylesheetUrl,
  localeDate
}: PrintDocumentInput): string => {
  const label = version.tipo === "publicacao"
    ? "Publicação"
    : version.tipo === "restauracao" ? "Restauração" : "Checkpoint";
  return `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(version.titulo)} — versão ${version.numero}</title>
  <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.19.1/dist/katex.min.css">
  <link rel="stylesheet" href="${escapeHtml(stylesheetUrl)}">
  <style>
    @page { size: A4 portrait; margin: 18mm 16mm 20mm; }
    html, body { background: #fff !important; color: #1f2430 !important; overflow: visible !important; }
    body { margin: 0 !important; font-family: Arial, sans-serif !important; }
    .version-print-shell { width: 100%; }
    .version-print-header { margin: 0 0 12mm; padding: 0 0 5mm; border-bottom: 1px solid #aeb5c0; }
    .version-print-header h1 { margin: 0 0 2mm; color: #171a21; font-size: 20pt; line-height: 1.15; }
    .version-print-header p { margin: 0; color: #555d6b; font-size: 9pt; }
    .version-print-content, .version-print-content .tiptap { min-height: 0 !important; padding: 0 !important; border: 0 !important; background: #fff !important; color: #1f2430 !important; box-shadow: none !important; }
    .version-print-content .tiptap { font-size: 11pt; line-height: 1.5; }
    .version-print-content h1, .version-print-content h2, .version-print-content h3 { break-after: avoid-page; color: #171a21 !important; }
    .version-print-content p, .version-print-content li { orphans: 3; widows: 3; }
    .version-print-content table { width: 100%; border-collapse: collapse; break-inside: avoid; }
    .version-print-content th, .version-print-content td { border: 1px solid #8d95a1 !important; padding: 2.5mm; color: #1f2430 !important; background: #fff !important; }
    .version-print-content th { background: #eef1f5 !important; }
    .version-print-content img { max-width: 100% !important; height: auto !important; break-inside: avoid; }
    .version-print-content [data-page-break] { break-after: page; height: 0; margin: 0; border: 0; }
    .version-print-content [data-page-break] span { display: none; }
    .version-print-content .formula-block { break-inside: avoid; border-color: #c9ced6 !important; background: #f8f9fb !important; }
    .version-print-content .formula-output { overflow: visible !important; padding-inline: 0 !important; }
    .version-print-content .katex-display { width: 100% !important; min-width: 0 !important; overflow: visible !important; }
    .version-print-content .katex { font-size: 1em !important; }
    .version-print-content .formula-rendered, .version-print-content .formula-where-item, .version-print-content .acronym-ref { color: #171a21 !important; }
    .version-print-content .formula-block-actions { display: none !important; }
    @media print { .version-print-header { break-after: avoid-page; } }
  </style>
</head>
<body>
  <main class="version-print-shell">
    <header class="version-print-header">
      <h1>${escapeHtml(version.titulo)}</h1>
      <p>Versão ${version.numero} · ${label} · ${escapeHtml(localeDate)}</p>
    </header>
    <article class="version-print-content">${bodyHtml}</article>
  </main>
</body>
</html>`;
};

export const openPrintDocument = (html: string, target?: Window | null): Window => {
  const popup = target ?? window.open("", "_blank");
  if (!popup) throw new Error("O navegador bloqueou a janela de exportação. Permita pop-ups e tente novamente.");
  try { popup.opener = null; } catch { /* Algumas engines bloqueiam a alteração; a janela continua utilizável. */ }
  let printScheduled = false;
  const printWhenReady = (): void => {
    if (printScheduled) return;
    printScheduled = true;
    const images = Array.from(popup.document.images);
    const ready = images.map((image) => image.complete
      ? Promise.resolve()
      : new Promise<void>((resolve) => {
          image.addEventListener("load", () => resolve(), { once: true });
          image.addEventListener("error", () => resolve(), { once: true });
        }));
    void Promise.all([popup.document.fonts?.ready ?? Promise.resolve(), ...ready]).then(() => popup.print());
  };
  popup.document.open();
  popup.addEventListener("load", printWhenReady, { once: true });
  popup.document.write(html);
  popup.document.close();
  if (popup.document.readyState === "complete") window.setTimeout(printWhenReady, 0);
  return popup;
};
