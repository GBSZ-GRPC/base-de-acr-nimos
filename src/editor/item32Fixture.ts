import type { JSONContent } from "@tiptap/core";
import type { FormulaAttributes } from "./formula";
import type { AcronymRecord } from "./types";

const record = (id: string, acronym: string, description: string, dimensions: string[]): AcronymRecord => ({
  id,
  acronimo: acronym,
  nome_extenso: description,
  descricao: description,
  dimensoes: dimensions,
  active: true,
  updated_at: "2026-10-25T00:00:00Z"
});

export const ITEM32_INTRO = "32. O Total de Consumo do Agente é determinado pela soma do consumo de todas as cargas do agente, por submercado e período de comercialização “j”, sendo que (I) para os consumidores livres é abatido o seu consumo cativo apurado e para os distribuidores é somado o consumo cativo dos consumidores livres, (II) para os agentes varejistas é somado o consumo agregado proveniente da modalidade de simplificação de medição e para os distribuidores é subtraído o consumo agregado de responsabilidade do varejista e (III) para os consumidores livres aderidos à CCEE ou representados por varejistas é abatido o consumo em atraso de suspensão de fornecimento e para os distribuidores é somado o consumo em atraso de suspensão de fornecimento, de acordo com a seguinte expressão:";

export const ITEM32_CATALOG = new Map<string, AcronymRecord>([
  ["item32-trc", record("item32-trc", "TRC", "Total de Consumo do Agente", ["a", "s", "j"])],
  ["item32-rc", record("item32-rc", "RC", "Consumo Reconciliado", ["c", "j"])],
  ["item32-cat-cl", record("item32-cat-cl", "TRC_CAT_CL", "Total de Consumo Cativo do Consumidor Livre", ["a", "s", "j"])],
  ["item32-cat-dg", record("item32-cat-dg", "TRC_CAT_D_G", "Total de Consumo Cativo Associado ao Distribuidor ou Gerador", ["a", "s", "j"])],
  ["item32-agreg-dis", record("item32-agreg-dis", "TRC_AGREG_DIS_A", "Consumo Agregado a ser Abatido do Perfil de Agente de Distribuição", ["a", "s", "j"])],
  ["item32-agreg-var", record("item32-agreg-var", "TRC_AGREG_VAR", "Consumo Total Agregado no Perfil Varejista de Medição Simplificada", ["a", "s", "j"])],
  ["item32-susp-dis", record("item32-susp-dis", "TRC_ATR_SUSP_DIS_A", "Consumo em Atraso de Suspensão Associado ao Perfil de Agente de Distribuição", ["a", "s", "j"])],
  ["item32-susp-cl", record("item32-susp-cl", "TRC_ATR_SUSP_CL", "Consumo em Atraso de Suspensão do Consumidor Livre", ["a", "s", "j"])]
]);

export const ITEM32_FORMULA: FormulaAttributes = {
  schemaVersion: 1,
  formulaId: "prova-item-32",
  template: String.raw`{{trc}} = \sum_{\substack{C \in s \\ C \in a}} {{rc}} - {{cat_cl}} + {{cat_dg}} - {{agreg_dis}} + {{agreg_var}} + {{susp_dis}} - {{susp_cl}}`,
  refs: {
    trc: { acronymId: "item32-trc", indices: ["a", "s", "j"] },
    rc: { acronymId: "item32-rc", indices: ["c", "j"] },
    cat_cl: { acronymId: "item32-cat-cl", indices: ["a", "s", "j"] },
    cat_dg: { acronymId: "item32-cat-dg", indices: ["a", "s", "j"] },
    agreg_dis: { acronymId: "item32-agreg-dis", indices: ["a", "s", "j"] },
    agreg_var: { acronymId: "item32-agreg-var", indices: ["a", "s", "j"] },
    susp_dis: { acronymId: "item32-susp-dis", indices: ["a", "s", "j"] },
    susp_cl: { acronymId: "item32-susp-cl", indices: ["a", "s", "j"] }
  },
  whereOrder: ["trc", "rc", "cat_cl", "cat_dg", "agreg_dis", "agreg_var", "susp_dis", "susp_cl"],
  hiddenRefs: []
};

export const ITEM32_DOCUMENT: JSONContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [{ type: "text", text: ITEM32_INTRO }]
    },
    {
      type: "formulaBlock",
      attrs: ITEM32_FORMULA
    }
  ]
};

export const resolveItem32Acronym = (id: string): AcronymRecord | null => ITEM32_CATALOG.get(id) ?? null;
