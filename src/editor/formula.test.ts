import { describe, expect, it } from "vitest";
import {
  catalogCalculationLines,
  formulaWhereEntries,
  renderCatalogCalculation,
  renderFormulaTemplate,
  renderKatex,
  validateFormula,
  type FormulaAttributes
} from "./formula";
import type { AcronymRecord } from "./types";

const record = (id: string, acronym: string, description: string): AcronymRecord => ({
  id,
  acronimo: acronym,
  nome_extenso: description,
  descricao: description,
  active: true,
  updated_at: "2026-10-24T00:00:00Z"
});

const catalog = new Map<string, AcronymRecord>([
  ["trc", record("trc", "TRC", "Consumo Total do Perfil do Agente")],
  ["rc", record("rc", "RC", "Consumo Reconciliado da Carga")],
  ["cat-cl", record("cat-cl", "TRC_CAT_CL", "Total de Consumo Cativo do Consumidor Livre")],
  ["cat-dg", record("cat-dg", "TRC_CAT_D_G", "Consumo Cativo Associado ao Distribuidor")],
  ["agreg-dis", record("agreg-dis", "TRC_AGREG_DIS_A", "Consumo Agregado Abatido da Distribuição")],
  ["agreg-var", record("agreg-var", "TRC_AGREG_VAR", "Consumo Agregado do Varejista")],
  ["susp-dis", record("susp-dis", "TRC_ATR_SUSP_DIS_A", "Consumo por Atraso de Suspensão da Distribuição")],
  ["susp-cl", record("susp-cl", "TRC_ATR_SUSP_CL", "Consumo por Atraso de Suspensão do Consumidor")]
]);

const item32: FormulaAttributes = {
  schemaVersion: 1,
  formulaId: "item-32",
  template: String.raw`{{trc}} = \sum_{\substack{c \in s \\ c \in a}} {{rc}} - {{cat_cl}} + {{cat_dg}} - {{agreg_dis}} + {{agreg_var}} + {{susp_dis}} - {{susp_cl}}`,
  refs: {
    trc: { acronymId: "trc", indices: ["a", "s", "j"] },
    rc: { acronymId: "rc", indices: ["c", "j"] },
    cat_cl: { acronymId: "cat-cl", indices: ["a", "s", "j"] },
    cat_dg: { acronymId: "cat-dg", indices: ["a", "s", "j"] },
    agreg_dis: { acronymId: "agreg-dis", indices: ["a", "s", "j"] },
    agreg_var: { acronymId: "agreg-var", indices: ["a", "s", "j"] },
    susp_dis: { acronymId: "susp-dis", indices: ["a", "s", "j"] },
    susp_cl: { acronymId: "susp-cl", indices: ["a", "s", "j"] }
  },
  whereOrder: ["trc", "rc", "cat_cl", "cat_dg", "agreg_dis", "agreg_var", "susp_dis", "susp_cl"],
  hiddenRefs: []
};

const resolve = (id: string): AcronymRecord | null => catalog.get(id) ?? null;

describe("fórmulas estruturadas da Etapa 4", () => {
  it("reproduz a expressão do item 32 com somatório condicionado e oito referências por ID", () => {
    const rendered = renderFormulaTemplate(item32, resolve);
    expect(rendered.missingAliases).toEqual([]);
    expect(rendered.unresolvedAcronymIds).toEqual([]);
    expect(rendered.latex).toContain(String.raw`\sum_{\substack{c \in s \\ c \in a}}`);
    expect(rendered.latex).toContain(String.raw`\mathrm{TRC}_{a,s,j}`);
    expect(rendered.latex).toContain(String.raw`\mathrm{TRC\_CAT\_CL}_{a,s,j}`);
    expect(validateFormula(item32, resolve)).toEqual([]);

    const element = document.createElement("div");
    renderKatex(element, rendered.latex, true);
    expect(element.querySelector(".katex-display")).not.toBeNull();
    expect(element.textContent).toContain("TRC");
  });

  it("gera Onde em ordem, permite ocultar e mantém descrições sincronizadas", () => {
    expect(formulaWhereEntries(item32, resolve).map((entry) => entry.alias)).toEqual(item32.whereOrder);

    const customized = {
      ...item32,
      whereOrder: ["rc", "trc", ...item32.whereOrder.slice(2)],
      hiddenRefs: ["cat_cl"]
    };
    expect(formulaWhereEntries(customized, resolve).map((entry) => entry.alias).slice(0, 3)).toEqual(["rc", "trc", "cat_dg"]);

    catalog.set("rc", { ...catalog.get("rc")!, descricao: "Descrição atualizada no catálogo" });
    expect(formulaWhereEntries(customized, resolve)[0]?.record?.descricao).toBe("Descrição atualizada no catálogo");
  });

  it("deduplica Onde por ID e índices, mas preserva as variáveis na fórmula", () => {
    const duplicated: FormulaAttributes = {
      ...item32,
      template: String.raw`{{rc}} + {{rc_repetido}}`,
      refs: {
        rc: { acronymId: "rc", indices: ["c", "j"] },
        rc_repetido: { acronymId: "rc", indices: ["c", "j"] }
      },
      whereOrder: ["rc_repetido", "rc"],
      hiddenRefs: []
    };
    expect(renderFormulaTemplate(duplicated, resolve).aliases).toEqual(["rc", "rc_repetido"]);
    expect(formulaWhereEntries(duplicated, resolve)).toHaveLength(1);
    expect(formulaWhereEntries(duplicated, resolve)[0]?.alias).toBe("rc_repetido");
  });

  it("diagnostica placeholder sem vínculo, ID ausente e LaTeX inválido", () => {
    expect(validateFormula({ template: "{{sem_ref}}", refs: {} }, resolve)[0]).toContain("sem acrônimo");
    expect(validateFormula({ template: "{{x}}", refs: { x: { acronymId: "inexistente", indices: [] } } }, resolve)[0]).toContain("ausente");
    expect(validateFormula({ template: String.raw`\frac{`, refs: {} }, resolve)[0]).toContain("LaTeX inválido");
  });

  it("modela um cálculo completo com linha de comando e Onde independente de placeholders", () => {
    const complete: AcronymRecord = {
      ...record("tot-gp", "TOT_GP", "Geração Total Participante do Rateio de Perdas"),
      numero_linha_comando: "2.1",
      texto_linha_comando: "Texto completo da linha de comando.",
      formula_latex: String.raw`TOT\_GP_j = \sum_{p \in PPRB} MED\_G\_PRB_{p,j}`,
      acronimos_usados_equacao: ["MED_G_PRB"]
    };
    catalog.set("tot-gp", complete);
    const attributes: FormulaAttributes = {
      schemaVersion: 1,
      formulaId: "completa-tot-gp",
      template: complete.formula_latex!,
      refs: {
        tot_gp: { acronymId: "tot-gp", indices: ["j"] },
        med_g_prb: { acronymId: "rc", indices: ["p", "j"] }
      },
      whereOrder: ["tot_gp", "med_g_prb"],
      hiddenRefs: [],
      sourceAcronymId: "tot-gp"
    };

    expect(catalogCalculationLines(complete)).toEqual([expect.objectContaining({
      number: "2.1",
      text: "Texto completo da linha de comando.",
      latex: expect.stringContaining("TOT\\_GP")
    })]);
    expect(formulaWhereEntries(attributes, resolve).map((entry) => entry.alias)).toEqual(["tot_gp", "med_g_prb"]);
    expect(validateFormula(attributes, resolve)).toEqual([]);

    const element = document.createElement("div");
    renderCatalogCalculation(element, complete);
    expect(element.querySelector(".catalog-command-number")?.textContent).toBe("2.1");
    expect(element.querySelector(".catalog-command-text")?.textContent).toContain("linha de comando");
    expect(element.querySelector(".catalog-command-formula .katex")).not.toBeNull();
  });
});

