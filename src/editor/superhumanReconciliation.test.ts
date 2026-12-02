import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

type CommandLine = {
  numero?: string | null;
  texto?: string | null;
};

type CatalogRecord = {
  acronimo: string;
  descricao?: string | null;
  nome_extenso?: string | null;
  valores_possiveis?: string | null;
  unidade?: string | null;
  texto_quadro_importante?: string | null;
  texto_linha_comando?: string | null;
  linhas_comando?: CommandLine[];
};

type ReconciliationRecord = {
  acronimo: string;
  nome_extenso?: string;
  valores_possiveis?: string;
  unidade?: string;
  texto_quadro_importante?: string;
  linhas_comando: Array<{ numero: string | null; texto: string }>;
};

const catalog = JSON.parse(
  readFileSync(resolve(process.cwd(), "dist/data/acronimos.json"), "utf8"),
) as CatalogRecord[];
const reconciliation = JSON.parse(
  readFileSync(
    resolve(process.cwd(), "data/reconciliacao_superhuman_00_02.json"),
    "utf8",
  ),
) as {
  fonte: {
    acronimos_unicos: number;
    textos_linha_comando: number;
  };
  registros: ReconciliationRecord[];
};

const byAcronym = new Map(catalog.map((record) => [record.acronimo, record]));

describe("reconciliação com o Superhuman Docs", () => {
  it("cobre os 122 acrônimos e os 115 textos auditados", () => {
    expect(reconciliation.fonte.acronimos_unicos).toBe(122);
    expect(reconciliation.registros).toHaveLength(122);
    expect(
      reconciliation.registros.reduce(
        (total, record) => total + record.linhas_comando.length,
        0,
      ),
    ).toBe(115);
    expect(reconciliation.fonte.textos_linha_comando).toBe(115);
  });

  it("mantém os campos sincronizados com a fonte auditada", () => {
    for (const expected of reconciliation.registros) {
      const actual = byAcronym.get(expected.acronimo);
      expect(actual, `acrônimo ausente: ${expected.acronimo}`).toBeDefined();

      for (const field of [
        "nome_extenso",
        "valores_possiveis",
        "unidade",
        "texto_quadro_importante",
      ] as const) {
        if (expected[field] === undefined) continue;
        expect(actual?.[field], `${expected.acronimo}.${field}`).toBe(
          expected[field],
        );
      }
    }
  });

  it("preserva exatamente cada texto e número de linha de comando", () => {
    for (const expected of reconciliation.registros) {
      if (!expected.linhas_comando.length) continue;
      const actual = byAcronym.get(expected.acronimo);

      expect(actual?.texto_linha_comando).toBe(
        expected.linhas_comando.map((line) => line.texto).join("\n\n"),
      );
      for (const line of expected.linhas_comando) {
        expect(
          actual?.linhas_comando?.some(
            (candidate) =>
              candidate.numero === line.numero && candidate.texto === line.texto,
          ),
          `${expected.acronimo} ${line.numero ?? "sem número"}`,
        ).toBe(true);
      }
    }
  });

  it("não substitui descrição detalhada pelo texto da linha de comando", () => {
    for (const actual of catalog) {
      if (!actual.texto_linha_comando) continue;
      expect(actual.texto_linha_comando.trim()).not.toBe(
        actual.descricao?.trim(),
      );
    }
  });

  it("não propaga os quatro rótulos inconsistentes identificados na fonte", () => {
    expect(byAcronym.get("ADDC_PDI_MED_M")?.nome_extenso).toBe(
      "Ajuste com efeito no cálculo do PDI_MED",
    );
    expect(byAcronym.get("TRC_ATR_SUSP")?.nome_extenso).toBe(
      "Consumo Total das Cargas Sinalizadas na Situação de Atraso de Suspensão",
    );
    expect(byAcronym.get("F_PEN_RU50")?.nome_extenso).toContain("50 MW");
    expect(byAcronym.get("F_PEN_RU300")?.nome_extenso).toContain("300 MW");
  });
});
