import type { JSONContent } from "@tiptap/core";
import type { SupabaseClient } from "@supabase/supabase-js";

export const EDITOR_SCHEMA_VERSION = 1;

export const EMPTY_DOCUMENT: JSONContent = {
  type: "doc",
  content: [{ type: "paragraph" }]
};

export type DocumentStatus = "rascunho" | "publicado";

export interface DocumentRow {
  id: string;
  titulo: string;
  conteudo: JSONContent;
  pasta_id: string | null;
  status: DocumentStatus;
  schema_version: number;
  versao_atual: number;
  lock_version: number;
  autor_id: string | null;
  atualizado_por: string | null;
  criado_em: string;
  atualizado_em: string;
  excluido_em: string | null;
}

export type DocumentSummary = Pick<
  DocumentRow,
  | "id"
  | "titulo"
  | "status"
  | "versao_atual"
  | "lock_version"
  | "autor_id"
  | "atualizado_por"
  | "criado_em"
  | "atualizado_em"
>;

export interface BackendConfig {
  provider?: "supabase" | "mariadb" | "local";
  supabaseUrl?: string;
  supabasePublishableKey?: string;
  table?: string;
  auditTable?: string;
}

export interface AcronymPayload {
  id: string;
  acronimo: string;
  nome_extenso?: string | null;
  descricao?: string | null;
  tipo?: string | null;
  categoria?: string | null;
  assunto?: string | null;
  unidade?: string | null;
  dimensoes?: string[];
  dimensoes_detalhe?: Record<string, string>;
  es?: boolean | null;
  texto_es?: string | null;
  condicional?: string | null;
  secao_caderno?: string | null;
  formula_latex?: string | null;
  numero_linha_comando?: string | number | null;
  texto_linha_comando?: string | null;
  linhas_comando?: AcronymCommandLine[];
  dependencias?: string[];
  acronimos_usados_equacao?: string[];
}

export interface AcronymCommandLine {
  numero?: string | number | null;
  texto?: string | null;
  condicional?: string | null;
  formula_latex?: string | null;
}

export interface AcronymRecord extends AcronymPayload {
  active: boolean;
  updated_at: string;
}

export interface AcronymFilters {
  type: string;
  category: string;
  subject: string;
  es: string;
  unit: string;
  dimension: string;
  formula: string;
}

export interface DocumentAcronymUsage {
  documento_id: string;
  quantidade_ocorrencias: number;
  documento: Pick<DocumentRow, "id" | "titulo" | "status" | "atualizado_em"> | null;
}

export interface SaveDocumentInput {
  id: string;
  title: string;
  content: JSONContent;
  folderId: string | null;
  lockVersion: number;
}

export type DocumentVersionType = "checkpoint" | "publicacao" | "restauracao";

export interface DocumentVersionRow {
  id: string;
  documento_id: string;
  numero: number;
  titulo: string;
  conteudo: JSONContent;
  schema_version: number;
  snapshot_acronimos: Record<string, AcronymRecord>;
  tipo: DocumentVersionType;
  motivo: string | null;
  criado_por: string | null;
  criado_em: string;
}

export interface DocumentAttachment {
  id: string;
  documento_id: string;
  bucket: string;
  caminho: string;
  tipo: string;
  tamanho: number;
  sha256: string | null;
  texto_alternativo: string | null;
  legenda: string | null;
  criado_por: string | null;
  criado_em: string;
  excluido_em: string | null;
}

export interface AttachmentRepository {
  upload(documentId: string, userId: string, file: File): Promise<DocumentAttachment>;
  signedUrl(path: string): Promise<string>;
}

export interface DocumentRepository {
  list(search?: string): Promise<DocumentSummary[]>;
  get(id: string): Promise<DocumentRow>;
  create(title: string): Promise<DocumentRow>;
  rename(id: string, title: string, lockVersion: number): Promise<DocumentRow>;
  duplicate(id: string, title: string): Promise<DocumentRow>;
  remove(id: string, lockVersion: number): Promise<void>;
  save(input: SaveDocumentInput): Promise<DocumentRow>;
  listVersions(documentId: string): Promise<DocumentVersionRow[]>;
  checkpoint(id: string, lockVersion: number, reason?: string): Promise<DocumentRow>;
  publish(id: string, lockVersion: number, reason?: string): Promise<DocumentRow>;
  restore(id: string, version: number, lockVersion: number, reason?: string): Promise<DocumentRow>;
}

export interface Database {
  public: {
    Tables: {
      documento: {
        Row: DocumentRow;
        Insert: {
          id?: string;
          titulo: string;
          conteudo?: JSONContent;
          pasta_id?: string | null;
          status?: DocumentStatus;
          schema_version?: number;
          versao_atual?: number;
          lock_version?: number;
          autor_id?: string | null;
          atualizado_por?: string | null;
          criado_em?: string;
          atualizado_em?: string;
          excluido_em?: string | null;
        };
        Update: Partial<Database["public"]["Tables"]["documento"]["Insert"]>;
        Relationships: [];
      };
      documento_anexo: {
        Row: DocumentAttachment;
        Insert: {
          id?: string;
          documento_id: string;
          bucket?: string;
          caminho: string;
          tipo: string;
          tamanho: number;
          sha256?: string | null;
          texto_alternativo?: string | null;
          legenda?: string | null;
          criado_por?: string | null;
          criado_em?: string;
          excluido_em?: string | null;
        };
        Update: Partial<Database["public"]["Tables"]["documento_anexo"]["Insert"]>;
        Relationships: [];
      };
      acronimos: {
        Row: {
          id: string;
          acronimo: string;
          payload: AcronymPayload;
          active: boolean;
          created_at: string;
          updated_at: string;
          updated_by: string | null;
        };
        Insert: {
          id: string;
          acronimo: string;
          payload: AcronymPayload;
          active?: boolean;
          created_at?: string;
          updated_at?: string;
          updated_by?: string | null;
        };
        Update: Partial<Database["public"]["Tables"]["acronimos"]["Insert"]>;
        Relationships: [];
      };
      documento_acronimo: {
        Row: {
          documento_id: string;
          acronimo_id: string;
          quantidade_ocorrencias: number;
          atualizado_em: string;
        };
        Insert: {
          documento_id: string;
          acronimo_id: string;
          quantidade_ocorrencias?: number;
          atualizado_em?: string;
        };
        Update: Partial<Database["public"]["Tables"]["documento_acronimo"]["Insert"]>;
        Relationships: [];
      };
      documento_versao: {
        Row: DocumentVersionRow;
        Insert: {
          id?: string;
          documento_id: string;
          numero: number;
          titulo: string;
          conteudo: JSONContent;
          schema_version?: number;
          snapshot_acronimos?: Record<string, AcronymRecord>;
          tipo?: DocumentVersionType;
          motivo?: string | null;
          criado_por?: string | null;
          criado_em?: string;
        };
        Update: never;
        Relationships: [];
      };
    };
    Views: Record<string, never>;
    Functions: {
      criar_documento: {
        Args: { p_titulo: string; p_pasta_id: string | null };
        Returns: DocumentRow;
      };
      salvar_documento: {
        Args: {
          p_documento_id: string;
          p_titulo: string;
          p_conteudo: JSONContent;
          p_lock_version: number;
          p_pasta_id: string | null;
          p_schema_version: number;
        };
        Returns: DocumentRow;
      };
      duplicar_documento: {
        Args: { p_documento_id: string; p_titulo: string | null };
        Returns: DocumentRow;
      };
      renomear_documento: {
        Args: { p_documento_id: string; p_titulo: string; p_lock_version: number };
        Returns: DocumentRow;
      };
      excluir_documento: {
        Args: { p_documento_id: string; p_lock_version: number };
        Returns: string;
      };
      criar_checkpoint_documento: {
        Args: { p_documento_id: string; p_lock_version: number; p_motivo: string | null };
        Returns: DocumentRow;
      };
      publicar_documento: {
        Args: { p_documento_id: string; p_lock_version: number; p_motivo: string | null };
        Returns: DocumentRow;
      };
      restaurar_versao: {
        Args: {
          p_documento_id: string;
          p_numero: number;
          p_lock_version: number;
          p_motivo: string | null;
        };
        Returns: DocumentRow;
      };
    };
    Enums: Record<string, never>;
    CompositeTypes: Record<string, never>;
  };
}

declare global {
  interface Window {
    ACRONYM_BACKEND_CONFIG?: BackendConfig;
    __ACRONYM_SUPABASE_CLIENT__?: SupabaseClient<Database>;
    getAcronymSupabaseClient?: () => SupabaseClient<Database> | null;
  }
}
