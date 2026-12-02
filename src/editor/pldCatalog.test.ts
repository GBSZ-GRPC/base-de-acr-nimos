import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

type CommandLine = {
  condicional?: string | null;
  formula_latex?: string | null;
};

type AcronymRecord = {
  acronimo: string;
  descricao?: string | null;
  texto_linha_comando?: string | null;
  condicional?: string | null;
  formula_latex?: string | null;
  linhas_comando?: CommandLine[];
};

const catalog = JSON.parse(
  readFileSync(
    resolve(process.cwd(), "data/acronimos_preco_liquidacao_diferencas.json"),
    "utf8",
  ),
) as AcronymRecord[];

const byAcronym = new Map(catalog.map((record) => [record.acronimo, record]));

describe("catálogo do caderno de PLD", () => {
  it("mantém o texto integral da linha de comando do PLD_X", () => {
    expect(byAcronym.get("PLD_X")?.texto_linha_comando).toBe(
      "O PLD_X é obtido a partir da mediana dos valores do PLD Médio atualizados e limitados, considerando o intervalo de tempo que se inicia em janeiro de 2001 e vai até o mês de dezembro do ano anterior ao ano de cálculo do PLD_X, através da seguinte expressão:",
    );
  });

  it.each(["PLD_MM", "PLD_MMA", "PLD_MMAL", "PLD_X"])(
    "renderiza o quantificador de %s dentro da equação, abaixo da fórmula",
    (acronimo) => {
      const record = byAcronym.get(acronimo);
      expect(record?.condicional).toBeNull();
      expect(record?.linhas_comando?.[0]?.condicional).toBeNull();
      expect(record?.formula_latex).toContain("\\\\[0.8em]\\forall\\,m\\in MX");
      expect(record?.linhas_comando?.[0]?.formula_latex).toBe(record?.formula_latex);
    },
  );

  it("não usa a descrição resumida como texto da linha de comando", () => {
    for (const record of catalog) {
      if (!record.texto_linha_comando) continue;
      expect(record.texto_linha_comando.trim()).not.toBe(record.descricao?.trim());
    }
  });
});
