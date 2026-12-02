import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { DocumentConflictError, SupabaseDocumentRepository } from "./supabaseRepository";
import { EMPTY_DOCUMENT, type Database, type DocumentRow } from "./types";

const row: DocumentRow = {
  id: "11111111-1111-4111-8111-111111111111",
  titulo: "Caderno de teste",
  conteudo: EMPTY_DOCUMENT,
  pasta_id: null,
  status: "rascunho",
  schema_version: 1,
  versao_atual: 0,
  lock_version: 3,
  autor_id: "22222222-2222-4222-8222-222222222222",
  atualizado_por: "22222222-2222-4222-8222-222222222222",
  criado_em: "2026-10-23T20:00:00Z",
  atualizado_em: "2026-10-23T21:00:00Z",
  excluido_em: null
};

function queryBuilder() {
  const builder = {
    select: vi.fn(() => builder),
    is: vi.fn(() => builder),
    order: vi.fn(() => builder),
    ilike: vi.fn(() => builder),
    eq: vi.fn(() => builder),
    single: vi.fn(async () => ({ data: row, error: null })),
    then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data: [row], error: null }).then(resolve)
  };
  return builder;
}

function clientMock() {
  const builder = queryBuilder();
  const rpc = vi.fn(async (name: string): Promise<{
    data: DocumentRow | string | null;
    error: PostgrestError | null;
  }> => ({
    data: name === "excluir_documento" ? row.id : row,
    error: null
  }));
  const client = {
    from: vi.fn(() => builder),
    rpc
  } as unknown as SupabaseClient<Database>;
  return { client, builder, rpc };
}

describe("SupabaseDocumentRepository", () => {
  it("lista, lê e executa todo o CRUD pelo contrato da Etapa 1", async () => {
    const { client, builder, rpc } = clientMock();
    const repository = new SupabaseDocumentRepository(client);

    await expect(repository.list("teste")).resolves.toHaveLength(1);
    expect(builder.ilike).toHaveBeenCalledWith("titulo", "%teste%");
    await expect(repository.get(row.id)).resolves.toEqual(row);

    await expect(repository.create("Novo caderno")).resolves.toEqual(row);
    await expect(repository.save({
      id: row.id,
      title: row.titulo,
      content: row.conteudo,
      folderId: null,
      lockVersion: row.lock_version
    })).resolves.toEqual(row);
    await expect(repository.rename(row.id, "Título novo", row.lock_version)).resolves.toEqual(row);
    await expect(repository.duplicate(row.id, "Cópia")).resolves.toEqual(row);
    await expect(repository.remove(row.id, row.lock_version)).resolves.toBeUndefined();
    await expect(repository.listVersions(row.id)).resolves.toHaveLength(1);
    await expect(repository.checkpoint(row.id, row.lock_version, "Revisão")).resolves.toEqual(row);
    await expect(repository.publish(row.id, row.lock_version, "Publicação")).resolves.toEqual(row);
    await expect(repository.restore(row.id, 1, row.lock_version, "Restauração")).resolves.toEqual(row);

    expect(rpc.mock.calls.map(([name]) => name)).toEqual([
      "criar_documento",
      "salvar_documento",
      "renomear_documento",
      "duplicar_documento",
      "excluir_documento",
      "criar_checkpoint_documento",
      "publicar_documento",
      "restaurar_versao"
    ]);
    expect(rpc).toHaveBeenCalledWith("renomear_documento", {
      p_documento_id: row.id,
      p_titulo: "Título novo",
      p_lock_version: row.lock_version
    });
    expect(rpc).toHaveBeenCalledWith("restaurar_versao", {
      p_documento_id: row.id,
      p_numero: 1,
      p_lock_version: row.lock_version,
      p_motivo: "Restauração"
    });
  });

  it("converte o SQLSTATE de concorrência em conflito de documento", async () => {
    const { client, rpc } = clientMock();
    rpc.mockResolvedValueOnce({
      data: null,
      error: {
        code: "40001",
        message: "CONFLITO_VERSAO_DOCUMENTO",
        details: "",
        hint: "",
        name: "PostgrestError"
      } as unknown as PostgrestError
    });
    const repository = new SupabaseDocumentRepository(client);

    await expect(repository.save({
      id: row.id,
      title: row.titulo,
      content: row.conteudo,
      folderId: null,
      lockVersion: 1
    })).rejects.toBeInstanceOf(DocumentConflictError);
  });
});
