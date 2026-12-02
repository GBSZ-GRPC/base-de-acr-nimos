import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import {
  EDITOR_SCHEMA_VERSION,
  type Database,
  type DocumentRepository,
  type DocumentRow,
  type DocumentSummary,
  type DocumentVersionRow,
  type SaveDocumentInput
} from "./types";

const SUMMARY_COLUMNS = [
  "id",
  "titulo",
  "status",
  "versao_atual",
  "lock_version",
  "autor_id",
  "atualizado_por",
  "criado_em",
  "atualizado_em"
].join(",");

export class DocumentConflictError extends Error {
  constructor(message = "Este documento foi alterado em outro dispositivo. Recarregue antes de continuar.") {
    super(message);
    this.name = "DocumentConflictError";
  }
}

function throwRepositoryError(error: PostgrestError | null): never {
  if (error?.code === "40001" || error?.message.includes("CONFLITO_VERSAO_DOCUMENTO")) {
    throw new DocumentConflictError();
  }
  if (error?.code === "42501") {
    if (error.message.includes("PUBLICAR")) {
      throw new Error("Somente administradores podem publicar cadernos.");
    }
    if (error.message.includes("RESTAURAR")) {
      throw new Error("Somente administradores podem restaurar versões.");
    }
    throw new Error("Sua conta não possui permissão para editar cadernos.");
  }
  if (error?.message.includes("ACRONIMO_REFERENCIADO_NAO_ENCONTRADO")) {
    throw new Error("A versão não pode ser criada porque há uma referência de acrônimo ausente no catálogo.");
  }
  throw new Error(error?.message || "Não foi possível acessar os documentos.");
}

function oneRow(data: DocumentRow | DocumentRow[] | null, error: PostgrestError | null): DocumentRow {
  if (error) throwRepositoryError(error);
  const row = Array.isArray(data) ? data[0] : data;
  if (!row) throw new Error("O documento não foi retornado pelo servidor.");
  return row;
}

type RpcResponse<T> = { data: T | T[] | null; error: PostgrestError | null };

async function callRpc<Args extends Record<string, unknown>, Result>(
  client: SupabaseClient<Database>,
  name: string,
  args: Args
): Promise<RpcResponse<Result>> {
  // O wrapper mantém o contrato de cada RPC explícito enquanto os tipos gerados
  // pelo CLI ainda não fazem parte do repositório.
  const rpc = client.rpc as unknown as (
    functionName: string,
    parameters: Record<string, unknown>
  ) => PromiseLike<RpcResponse<Result>>;
  return rpc.call(client, name, args);
}

export class SupabaseDocumentRepository implements DocumentRepository {
  constructor(private readonly client: SupabaseClient<Database>) {}

  async list(search = ""): Promise<DocumentSummary[]> {
    let query = this.client
      .from("documento")
      .select(SUMMARY_COLUMNS)
      .is("excluido_em", null)
      .order("atualizado_em", { ascending: false });
    const term = search.trim();
    if (term) query = query.ilike("titulo", `%${term.replaceAll("%", "\\%").replaceAll("_", "\\_")}%`);
    const { data, error } = await query;
    if (error) throwRepositoryError(error);
    return (data ?? []) as unknown as DocumentSummary[];
  }

  async get(id: string): Promise<DocumentRow> {
    const { data, error } = await this.client
      .from("documento")
      .select("*")
      .eq("id", id)
      .is("excluido_em", null)
      .single();
    return oneRow(data, error);
  }

  async create(title: string): Promise<DocumentRow> {
    const { data, error } = await callRpc<
      { p_titulo: string; p_pasta_id: string | null },
      DocumentRow
    >(this.client, "criar_documento", {
      p_titulo: title,
      p_pasta_id: null
    });
    return oneRow(data, error);
  }

  async rename(id: string, title: string, lockVersion: number): Promise<DocumentRow> {
    const { data, error } = await callRpc<
      { p_documento_id: string; p_titulo: string; p_lock_version: number },
      DocumentRow
    >(this.client, "renomear_documento", {
      p_documento_id: id,
      p_titulo: title,
      p_lock_version: lockVersion
    });
    return oneRow(data, error);
  }

  async duplicate(id: string, title: string): Promise<DocumentRow> {
    const { data, error } = await callRpc<
      { p_documento_id: string; p_titulo: string },
      DocumentRow
    >(this.client, "duplicar_documento", {
      p_documento_id: id,
      p_titulo: title
    });
    return oneRow(data, error);
  }

  async remove(id: string, lockVersion: number): Promise<void> {
    const { error } = await callRpc<
      { p_documento_id: string; p_lock_version: number },
      string
    >(this.client, "excluir_documento", {
      p_documento_id: id,
      p_lock_version: lockVersion
    });
    if (error) throwRepositoryError(error);
  }

  async save(input: SaveDocumentInput): Promise<DocumentRow> {
    const { data, error } = await callRpc<{
      p_documento_id: string;
      p_titulo: string;
      p_conteudo: unknown;
      p_lock_version: number;
      p_pasta_id: string | null;
      p_schema_version: number;
    }, DocumentRow>(this.client, "salvar_documento", {
      p_documento_id: input.id,
      p_titulo: input.title,
      p_conteudo: input.content,
      p_lock_version: input.lockVersion,
      p_pasta_id: input.folderId,
      p_schema_version: EDITOR_SCHEMA_VERSION
    });
    return oneRow(data, error);
  }

  async listVersions(documentId: string): Promise<DocumentVersionRow[]> {
    const { data, error } = await this.client
      .from("documento_versao")
      .select("*")
      .eq("documento_id", documentId)
      .order("numero", { ascending: false });
    if (error) throwRepositoryError(error);
    return (data ?? []) as unknown as DocumentVersionRow[];
  }

  async checkpoint(id: string, lockVersion: number, reason = ""): Promise<DocumentRow> {
    const { data, error } = await callRpc<{
      p_documento_id: string;
      p_lock_version: number;
      p_motivo: string | null;
    }, DocumentRow>(this.client, "criar_checkpoint_documento", {
      p_documento_id: id,
      p_lock_version: lockVersion,
      p_motivo: reason.trim() || null
    });
    return oneRow(data, error);
  }

  async publish(id: string, lockVersion: number, reason = ""): Promise<DocumentRow> {
    const { data, error } = await callRpc<{
      p_documento_id: string;
      p_lock_version: number;
      p_motivo: string | null;
    }, DocumentRow>(this.client, "publicar_documento", {
      p_documento_id: id,
      p_lock_version: lockVersion,
      p_motivo: reason.trim() || null
    });
    return oneRow(data, error);
  }

  async restore(id: string, version: number, lockVersion: number, reason = ""): Promise<DocumentRow> {
    const { data, error } = await callRpc<{
      p_documento_id: string;
      p_numero: number;
      p_lock_version: number;
      p_motivo: string | null;
    }, DocumentRow>(this.client, "restaurar_versao", {
      p_documento_id: id,
      p_numero: version,
      p_lock_version: lockVersion,
      p_motivo: reason.trim() || null
    });
    return oneRow(data, error);
  }
}
