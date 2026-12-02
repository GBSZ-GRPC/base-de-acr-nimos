import katex from "katex";
import type { AcronymRecord } from "./types";

export const FORMULA_SCHEMA_VERSION = 1;
export const FORMULA_MAX_LENGTH = 12_000;

export interface FormulaReference {
  acronymId: string;
  indices: string[];
}

export type FormulaReferences = Record<string, FormulaReference>;

export interface FormulaAttributes {
  schemaVersion: number;
  formulaId: string;
  template: string;
  refs: FormulaReferences;
  whereOrder: string[];
  hiddenRefs: string[];
  sourceAcronymId?: string | null;
}

export interface FormulaRenderModel {
  latex: string;
  aliases: string[];
  missingAliases: string[];
  unresolvedAcronymIds: string[];
}

export interface FormulaWhereEntry {
  alias: string;
  acronymId: string;
  indices: string[];
  record: AcronymRecord | null | undefined;
}

export type ResolveAcronym = (id: string) => AcronymRecord | null | undefined;

export interface CatalogCalculationLine {
  number: string;
  text: string;
  condition: string;
  latex: string;
}

const PLACEHOLDER_PATTERN = /\{\{([A-Za-z][A-Za-z0-9_-]*)\}\}/gu;

const stringArray = (value: unknown): string[] => Array.isArray(value)
  ? value.filter((item): item is string => typeof item === "string").map((item) => item.trim()).filter(Boolean)
  : [];

export const parseFormulaReferences = (value: unknown): FormulaReferences => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const references: FormulaReferences = {};
  for (const [alias, candidate] of Object.entries(value)) {
    if (!/^[A-Za-z][A-Za-z0-9_-]*$/u.test(alias) || !candidate || typeof candidate !== "object") continue;
    const acronymId = (candidate as { acronymId?: unknown }).acronymId;
    if (typeof acronymId !== "string" || !acronymId.trim()) continue;
    references[alias] = {
      acronymId: acronymId.trim(),
      indices: stringArray((candidate as { indices?: unknown }).indices)
    };
  }
  return references;
};

export const parseFormulaJsonAttribute = <T>(value: string | null, fallback: T): T => {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
};

export const formulaAliases = (template: string): string[] => {
  const aliases: string[] = [];
  for (const match of template.matchAll(PLACEHOLDER_PATTERN)) {
    const alias = match[1];
    if (alias && !aliases.includes(alias)) aliases.push(alias);
  }
  return aliases;
};

const escapeLatexSymbol = (value: string): string => value
  .replace(/\\/gu, "\\backslash ")
  .replace(/([{}_#$%&])/gu, "\\$1")
  .replace(/\^/gu, "\\hat{}")
  .replace(/~/gu, "\\tilde{}");

const GREEK_INDICES: Record<string, string> = {
  α: "\\alpha", β: "\\beta", γ: "\\gamma", δ: "\\delta", ε: "\\varepsilon",
  θ: "\\theta", λ: "\\lambda", μ: "\\mu", π: "\\pi", ρ: "\\rho",
  σ: "\\sigma", τ: "\\tau", φ: "\\varphi", ω: "\\omega"
};

export const indexToLatex = (value: string): string => {
  const trimmed = value.trim();
  if (!trimmed) return "";
  let latex = "";
  for (const character of trimmed) {
    if (GREEK_INDICES[character]) latex += GREEK_INDICES[character];
    else if (/^[A-Za-z0-9]$/u.test(character)) latex += character;
    else if (character === "*") latex += "^{*}";
    else if (character === "'") latex += "^{\\prime}";
    else latex += `\\text{${escapeLatexSymbol(character)}}`;
  }
  return latex;
};

export const acronymToLatex = (record: AcronymRecord, indices: string[]): string => {
  const symbol = `\\mathrm{${escapeLatexSymbol(record.acronimo)}}`;
  const renderedIndices = indices.map(indexToLatex).filter(Boolean);
  return renderedIndices.length ? `${symbol}_{${renderedIndices.join(",")}}` : symbol;
};

export const renderFormulaTemplate = (
  attributes: Pick<FormulaAttributes, "template" | "refs">,
  resolveAcronym: ResolveAcronym
): FormulaRenderModel => {
  const refs = parseFormulaReferences(attributes.refs);
  const aliases = formulaAliases(attributes.template);
  const missingAliases: string[] = [];
  const unresolvedAcronymIds: string[] = [];
  const latex = attributes.template.replace(PLACEHOLDER_PATTERN, (_placeholder, alias: string) => {
    const reference = refs[alias];
    if (!reference) {
      missingAliases.push(alias);
      return `\\text{[${escapeLatexSymbol(alias)}?]}`;
    }
    const record = resolveAcronym(reference.acronymId);
    if (!record) {
      unresolvedAcronymIds.push(reference.acronymId);
      return `\\text{[referência ausente]}`;
    }
    return acronymToLatex(record, reference.indices);
  });
  return {
    latex,
    aliases,
    missingAliases: [...new Set(missingAliases)],
    unresolvedAcronymIds: [...new Set(unresolvedAcronymIds)]
  };
};

export const formulaWhereEntries = (
  attributes: Pick<FormulaAttributes, "template" | "refs" | "whereOrder" | "hiddenRefs" | "sourceAcronymId">,
  resolveAcronym: ResolveAcronym
): FormulaWhereEntry[] => {
  const refs = parseFormulaReferences(attributes.refs);
  const templateOrder = formulaAliases(attributes.template);
  const order = [...stringArray(attributes.whereOrder), ...templateOrder, ...Object.keys(refs)];
  const hidden = new Set(stringArray(attributes.hiddenRefs));
  const visitedAliases = new Set<string>();
  const visitedSemanticRefs = new Set<string>();
  const entries: FormulaWhereEntry[] = [];
  for (const alias of order) {
    if (visitedAliases.has(alias) || hidden.has(alias)) continue;
    visitedAliases.add(alias);
    const reference = refs[alias];
    if (!reference || (!attributes.sourceAcronymId && !templateOrder.includes(alias))) continue;
    const semanticKey = `${reference.acronymId}\u0000${reference.indices.join("\u0000")}`;
    if (visitedSemanticRefs.has(semanticKey)) continue;
    visitedSemanticRefs.add(semanticKey);
    entries.push({
      alias,
      acronymId: reference.acronymId,
      indices: [...reference.indices],
      record: resolveAcronym(reference.acronymId)
    });
  }
  return entries;
};

const textValue = (value: unknown): string => value === null || value === undefined ? "" : String(value).trim();

export const normalizeCatalogLatex = (value: unknown): string => textValue(value)
  .replaceAll("\\bg{FEFEFE}", "")
  .trim();

export const catalogCalculationLines = (record: AcronymRecord): CatalogCalculationLine[] => {
  const structured = Array.isArray(record.linhas_comando)
    ? record.linhas_comando.filter((line) => line && (line.texto || line.condicional || line.formula_latex))
    : [];
  if (structured.length > 1) {
    return structured.map((line) => ({
      number: textValue(line.numero ?? record.numero_linha_comando),
      text: textValue(line.texto),
      condition: textValue(line.condicional),
      latex: normalizeCatalogLatex(line.formula_latex)
    }));
  }
  const line = structured[0];
  return [{
    number: textValue(line?.numero ?? record.numero_linha_comando),
    text: textValue(line?.texto ?? record.texto_linha_comando),
    condition: textValue(line?.condicional ?? record.condicional),
    latex: normalizeCatalogLatex(record.formula_latex ?? line?.formula_latex)
  }];
};

export const catalogPrimaryLatex = (record: AcronymRecord): string =>
  catalogCalculationLines(record).find((line) => line.latex)?.latex ?? "";

export const catalogDependencySymbols = (record: AcronymRecord): string[] => {
  const values = [record.acronimos_usados_equacao, record.dependencias]
    .flatMap((items) => Array.isArray(items) ? items : [])
    .map((value) => String(value).trim())
    .filter(Boolean);
  return [...new Set(values)];
};

export const renderCatalogCalculation = (container: HTMLElement, record: AcronymRecord): void => {
  container.replaceChildren();
  container.classList.add("catalog-calculation");
  for (const line of catalogCalculationLines(record)) {
    const step = document.createElement("section");
    step.className = "catalog-calculation-step";
    if (line.number) {
      const number = document.createElement("span");
      number.className = "catalog-command-number";
      number.textContent = line.number;
      step.append(number);
    }
    if (line.text) {
      const text = document.createElement("p");
      text.className = "catalog-command-text";
      text.textContent = line.text;
      step.append(text);
    }
    if (line.condition) {
      const condition = document.createElement("p");
      condition.className = "catalog-command-condition";
      condition.textContent = line.condition;
      step.append(condition);
    }
    const formula = document.createElement("div");
    formula.className = "catalog-command-formula";
    if (line.latex) {
      try {
        renderKatex(formula, line.latex, true);
      } catch (error) {
        formula.classList.add("formula-output-error");
        formula.textContent = error instanceof Error ? error.message : "Não foi possível renderizar a fórmula.";
      }
    } else {
      formula.classList.add("catalog-command-formula-empty");
      formula.textContent = "Este acrônimo não possui fórmula cadastrada.";
    }
    step.append(formula);
    container.append(step);
  }
};

export const validateFormula = (
  attributes: Pick<FormulaAttributes, "template" | "refs" | "sourceAcronymId">,
  resolveAcronym: ResolveAcronym
): string[] => {
  const errors: string[] = [];
  const source = attributes.sourceAcronymId ? resolveAcronym(attributes.sourceAcronymId) : null;
  if (attributes.sourceAcronymId && !source) errors.push("O acrônimo vinculado ao cálculo completo não está disponível no catálogo.");
  if (source && !catalogPrimaryLatex(source)) errors.push("O acrônimo selecionado não possui um cálculo completo cadastrado.");
  if (!attributes.template.trim()) errors.push("Informe a expressão LaTeX.");
  if (attributes.template.length > FORMULA_MAX_LENGTH) {
    errors.push(`A expressão excede o limite de ${FORMULA_MAX_LENGTH.toLocaleString("pt-BR")} caracteres.`);
  }
  const rendered = renderFormulaTemplate(attributes, resolveAcronym);
  if (rendered.missingAliases.length) {
    errors.push(`Placeholder(s) sem acrônimo: ${rendered.missingAliases.join(", ")}.`);
  }
  if (rendered.unresolvedAcronymIds.length) {
    errors.push(`Referência(s) ausente(s) no catálogo: ${rendered.unresolvedAcronymIds.join(", ")}.`);
  }
  if (attributes.sourceAcronymId) {
    const unresolvedSourceRefs = [...new Set(Object.values(parseFormulaReferences(attributes.refs))
      .filter((reference) => !resolveAcronym(reference.acronymId))
      .map((reference) => reference.acronymId))];
    if (unresolvedSourceRefs.length) {
      errors.push(`Referência(s) do cálculo completo ausente(s) no catálogo: ${unresolvedSourceRefs.join(", ")}.`);
    }
  }
  if (!errors.length) {
    try {
      const expressions = source
        ? catalogCalculationLines(source).map((line) => line.latex).filter(Boolean)
        : [rendered.latex];
      for (const expression of expressions) {
        katex.renderToString(expression, {
          displayMode: true,
          throwOnError: true,
          strict: "error",
          trust: false,
          maxExpand: 1_000
        });
      }
    } catch (error) {
      errors.push(error instanceof Error ? `LaTeX inválido: ${error.message}` : "LaTeX inválido.");
    }
  }
  return errors;
};

export const renderKatex = (element: HTMLElement, latex: string, displayMode: boolean): void => {
  katex.render(latex, element, {
    displayMode,
    throwOnError: true,
    strict: "warn",
    trust: false,
    maxExpand: 1_000,
    output: "htmlAndMathml"
  });
};

export const slugFormulaAlias = (value: string): string => {
  const slug = value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/gu, "")
    .toLocaleLowerCase("pt-BR")
    .replace(/[^a-z0-9]+/gu, "_")
    .replace(/^_+|_+$/gu, "");
  return /^[A-Za-z]/u.test(slug) ? slug : `ref_${slug || "acronimo"}`;
};

