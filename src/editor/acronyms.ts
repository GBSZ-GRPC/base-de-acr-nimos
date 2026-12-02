import type { RealtimeChannel, SupabaseClient } from "@supabase/supabase-js";
import type {
  AcronymFilters,
  AcronymPayload,
  AcronymRecord,
  Database,
  DocumentAcronymUsage
} from "./types";

export const EMPTY_ACRONYM_FILTERS: AcronymFilters = {
  type: "",
  category: "",
  subject: "",
  es: "",
  unit: "",
  dimension: "",
  formula: ""
};

export const normalizeAcronymText = (value: unknown): string => String(value ?? "")
  .normalize("NFD")
  .replace(/[\u0300-\u036f]/g, "")
  .toLocaleLowerCase("pt-BR")
  .trim();

const recordSearchText = (record: AcronymRecord): string => normalizeAcronymText([
  record.acronimo,
  record.nome_extenso,
  record.descricao,
  record.tipo,
  record.unidade,
  record.secao_caderno,
  record.categoria,
  record.assunto,
  record.texto_es,
  record.condicional,
  ...(record.dimensoes ?? []),
  ...(record.acronimos_usados_equacao ?? record.dependencias ?? [])
].join(" "));

export const filterAcronyms = (
  records: AcronymRecord[],
  query: string,
  filters: AcronymFilters
): AcronymRecord[] => records.filter((record) => {
  if (!record.active) return false;
  if (query && !recordSearchText(record).includes(normalizeAcronymText(query))) return false;
  if (filters.type && record.tipo !== filters.type) return false;
  if (filters.category && record.categoria !== filters.category) return false;
  if (filters.subject && record.assunto !== filters.subject) return false;
  if (filters.es === "yes" && record.es !== true) return false;
  if (filters.es === "no" && record.es !== false) return false;
  if (filters.es === "unknown" && record.es !== null) return false;
  if (filters.unit && record.unidade !== filters.unit) return false;
  if (filters.dimension && !(record.dimensoes ?? []).includes(filters.dimension)) return false;
  if (filters.formula === "yes" && !record.formula_latex) return false;
  if (filters.formula === "no" && record.formula_latex) return false;
  return true;
});

export const acronymFilterValues = (
  records: AcronymRecord[],
  selector: (record: AcronymRecord) => unknown | unknown[]
): string[] => [...new Set(records.flatMap((record) => {
  const value = selector(record);
  return (Array.isArray(value) ? value : [value])
    .filter((item): item is string => typeof item === "string" && item.trim().length > 0);
}))].sort((a, b) => a.localeCompare(b, "pt-BR", { sensitivity: "base", numeric: true }));

const toRecord = (row: {
  id: string;
  acronimo: string;
  payload: AcronymPayload;
  active: boolean;
  updated_at: string;
}): AcronymRecord => ({
  ...row.payload,
  id: row.id,
  acronimo: row.acronimo,
  active: row.active,
  updated_at: row.updated_at
});

export class AcronymCache {
  readonly #records = new Map<string, AcronymRecord | null>();

  get(id: string): AcronymRecord | null | undefined {
    return this.#records.get(id);
  }

  put(records: AcronymRecord[]): void {
    for (const record of records) this.#records.set(record.id, record);
  }

  markMissing(ids: Iterable<string>, resolved: Iterable<string>): void {
    const found = new Set(resolved);
    for (const id of ids) if (!found.has(id)) this.#records.set(id, null);
  }

  invalidate(id: string): void {
    this.#records.delete(id);
  }
}

export class SupabaseAcronymRepository {
  constructor(private readonly client: SupabaseClient<Database>) {}

  async listActive(): Promise<AcronymRecord[]> {
    const { data, error } = await this.client
      .from("acronimos")
      .select("id,acronimo,payload,active,updated_at")
      .eq("active", true)
      .order("acronimo", { ascending: true });
    if (error) throw new Error(error.message);
    return (data ?? []).map((row) => toRecord(row as never));
  }

  async resolve(ids: string[]): Promise<AcronymRecord[]> {
    const unique = [...new Set(ids.filter(Boolean))];
    if (!unique.length) return [];
    const { data, error } = await this.client
      .from("acronimos")
      .select("id,acronimo,payload,active,updated_at")
      .in("id", unique);
    if (error) throw new Error(error.message);
    return (data ?? []).map((row) => toRecord(row as never));
  }

  async documentsUsing(acronymId: string): Promise<DocumentAcronymUsage[]> {
    const query = this.client.from("documento_acronimo") as unknown as {
      select: (columns: string) => {
        eq: (column: string, value: string) => {
          is: (column: string, value: null) => PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>;
        };
      };
    };
    const { data, error } = await query
      .select("documento_id,quantidade_ocorrencias,documento:documento_id!inner(id,titulo,status,atualizado_em)")
      .eq("acronimo_id", acronymId)
      .is("documento.excluido_em", null);
    if (error) throw new Error(error.message);
    return (data ?? []) as DocumentAcronymUsage[];
  }

  subscribe(onChange: (id: string) => void): RealtimeChannel {
    return this.client
      .channel("editor-acronimos-cache")
      .on("postgres_changes", { event: "*", schema: "public", table: "acronimos" }, (payload) => {
        const row = (Object.keys(payload.new).length ? payload.new : payload.old) as { id?: unknown };
        if (typeof row.id === "string") onChange(row.id);
      })
      .subscribe();
  }
}
