import { describe, expect, it, vi } from "vitest";
import { AcronymCache, EMPTY_ACRONYM_FILTERS, SupabaseAcronymRepository, filterAcronyms } from "./acronyms";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { AcronymRecord, Database } from "./types";

const records: AcronymRecord[] = [
  {
    id: "a",
    acronimo: "TOT_P",
    nome_extenso: "Total de Perdas da Rede Básica",
    descricao: "Diferença entre geração e consumo",
    tipo: "Calculado",
    categoria: "Gerador",
    assunto: "Perdas",
    unidade: "MWh",
    dimensoes: ["j"],
    es: true,
    formula_latex: "TOT_P_j",
    active: true,
    updated_at: "2026-10-24T00:00:00Z"
  },
  {
    id: "b",
    acronimo: "MED_C",
    nome_extenso: "Medição de consumo",
    tipo: "Dado de Entrada",
    categoria: "Consumidor",
    assunto: "Medição",
    unidade: "MWh",
    dimensoes: ["c", "j"],
    es: null,
    formula_latex: null,
    active: true,
    updated_at: "2026-10-24T00:00:00Z"
  }
];

describe("catálogo compartilhado do seletor", () => {
  it("pesquisa por sigla, nome e descrição e reproduz os filtros públicos", () => {
    expect(filterAcronyms(records, "rede basica", { ...EMPTY_ACRONYM_FILTERS })).toHaveLength(1);
    expect(filterAcronyms(records, "consumo", { ...EMPTY_ACRONYM_FILTERS })).toHaveLength(2);
    expect(filterAcronyms(records, "", { ...EMPTY_ACRONYM_FILTERS, type: "Calculado", formula: "yes", dimension: "j" }))
      .toEqual([records[0]]);
    expect(filterAcronyms(records, "", { ...EMPTY_ACRONYM_FILTERS, es: "unknown" }))
      .toEqual([records[1]]);
  });

  it("reflete renome, inativação e referência ausente sem mudar o ID", () => {
    const cache = new AcronymCache();
    cache.put(records);
    cache.put([{ ...records[0]!, acronimo: "TOT_PERDAS", active: false, updated_at: "2026-10-24T01:00:00Z" }]);
    expect(cache.get("a")).toMatchObject({ id: "a", acronimo: "TOT_PERDAS", active: false });
    cache.markMissing(["a", "ausente"], ["a"]);
    expect(cache.get("ausente")).toBeNull();
  });

  it("resolve muitos blocos em uma única consulta e deduplica IDs", async () => {
    const query = {
      select: vi.fn(() => query),
      in: vi.fn(async (_column: string, ids: string[]) => ({
        data: ids.map((id) => ({ id, acronimo: id.toUpperCase(), payload: { id, acronimo: id.toUpperCase() }, active: true, updated_at: "2026-10-25T00:00:00Z" })),
        error: null
      }))
    };
    const client = { from: vi.fn(() => query) } as unknown as SupabaseClient<Database>;
    const repository = new SupabaseAcronymRepository(client);
    const result = await repository.resolve(Array.from({ length: 2_000 }, (_, index) => `acr-${index % 250}`));
    expect(result).toHaveLength(250);
    expect(client.from).toHaveBeenCalledTimes(1);
    expect(query.in).toHaveBeenCalledTimes(1);
    expect(query.in.mock.calls[0]?.[1]).toHaveLength(250);
  });
});
