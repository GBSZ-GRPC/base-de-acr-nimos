import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

type CommandLine = {
  numero?: string | null;
  texto?: string | null;
  formula_latex?: string | null;
};

type AcronymRecord = {
  id: string;
  acronimo: string;
  descricao?: string | null;
  unidade?: string | null;
  formula_latex?: string | null;
  texto_linha_comando?: string | null;
  paginas_pdf?: number[];
  linhas_comando?: CommandLine[];
};

const source = JSON.parse(
  readFileSync(resolve(process.cwd(), "data/acronimos_medicao_fisica.json"), "utf8"),
) as AcronymRecord[];
const fallback = JSON.parse(
  readFileSync(resolve(process.cwd(), "dist/data/acronimos.json"), "utf8"),
) as AcronymRecord[];
const byAcronym = new Map(source.map((record) => [record.acronimo, record]));

describe("catálogo do caderno de Medição Física", () => {
  it("contém as 23 siglas do caderno sem duplicidade", () => {
    expect(source).toHaveLength(23);
    expect(new Set(source.map((record) => record.acronimo)).size).toBe(23);
  });

  it("mantém uma única definição canônica por sigla no fallback", () => {
    const counts = new Map<string, number>();
    for (const record of fallback) {
      counts.set(record.acronimo, (counts.get(record.acronimo) ?? 0) + 1);
    }
    for (const record of source) {
      expect(counts.get(record.acronimo), record.acronimo).toBe(1);
      expect(fallback.find((item) => item.acronimo === record.acronimo)?.id).toBe(record.id);
    }
  });

  it("preserva unidade de energia ativa e reativa conforme o PDF", () => {
    expect(byAcronym.get("SCDE_C")?.unidade).toBe("kWh");
    expect(byAcronym.get("SCDE_G")?.unidade).toBe("kWh");
    expect(byAcronym.get("MRU_C")?.unidade).toBe("kVArh");
    expect(byAcronym.get("MRU_G")?.unidade).toBe("kVArh");
  });

  it("registra fórmulas, dependências e casos condicionais visualmente conferidos", () => {
    expect(byAcronym.get("M0_C")?.formula_latex).toContain("SCDE\\_C");
    expect(byAcronym.get("PRC")?.formula_latex).toContain("n+1");
    expect(byAcronym.get("PRC_C")?.formula_latex).toContain("\\begin{cases}");
    expect(byAcronym.get("PPC")?.formula_latex).toContain("rede consumidora");
    expect(byAcronym.get("PPG_RB")?.formula_latex).toContain("\\prod");
    expect(byAcronym.get("M_C_PRB")?.formula_latex).toContain("PPC\\_RB");
    expect(byAcronym.get("M_G_PRB")?.formula_latex).toContain("PPG\\_RB");
  });

  it("não confunde a descrição com o texto da linha de comando", () => {
    for (const record of source) {
      if (!record.texto_linha_comando) continue;
      expect(record.texto_linha_comando.trim()).not.toBe(record.descricao?.trim());
      expect(record.linhas_comando?.length).toBeGreaterThan(0);
    }
  });

  it("mantém rastreabilidade de página para todas as siglas", () => {
    for (const record of source) {
      expect(record.paginas_pdf?.length, record.acronimo).toBeGreaterThan(0);
    }
  });
});
