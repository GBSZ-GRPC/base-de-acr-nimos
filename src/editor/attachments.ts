import type { SupabaseClient } from "@supabase/supabase-js";
import type { AttachmentRepository, Database, DocumentAttachment } from "./types";

export const DOCUMENTS_BUCKET = "documentos";
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
export const ALLOWED_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
const IMAGE_EXTENSION_BY_TYPE: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "image/gif": ".gif"
};

export const safeImageFileName = (name: string, mimeType: string): string => {
  const extension = IMAGE_EXTENSION_BY_TYPE[mimeType];
  if (!extension) throw new Error("Formato de imagem sem extensão segura.");
  const base = name.replace(/\.[^.]+$/, "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80) || "imagem";
  return `${base}${extension}`;
};

const sha256 = async (file: File): Promise<string> => {
  const buffer = await file.arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return Array.from(new Uint8Array(digest)).map((value) => value.toString(16).padStart(2, "0")).join("");
};

export const validateImageFile = (file: File): void => {
  if (!ALLOWED_IMAGE_TYPES.has(file.type)) {
    throw new Error("Formato não permitido. Use PNG, JPEG, WebP ou GIF.");
  }
  if (file.size <= 0 || file.size > MAX_IMAGE_BYTES) {
    throw new Error("A imagem deve ter até 8 MiB.");
  }
};

export class SupabaseAttachmentRepository implements AttachmentRepository {
  constructor(private readonly client: SupabaseClient<Database>) {}

  async upload(documentId: string, userId: string, file: File): Promise<DocumentAttachment> {
    validateImageFile(file);
    const path = `${documentId}/${userId}/${crypto.randomUUID()}-${safeImageFileName(file.name, file.type)}`;
    const storage = this.client.storage.from(DOCUMENTS_BUCKET);
    const { error: uploadError } = await storage.upload(path, file, {
      cacheControl: "3600",
      contentType: file.type,
      upsert: false
    });
    if (uploadError) throw new Error(`Não foi possível enviar a imagem: ${uploadError.message}`);

    const digest = await sha256(file);
    const attachmentTable = this.client.from("documento_anexo") as any;
    const { data, error } = await attachmentTable
      .insert({
        documento_id: documentId,
        bucket: DOCUMENTS_BUCKET,
        caminho: path,
        tipo: file.type,
        tamanho: file.size,
        sha256: digest,
        texto_alternativo: file.name,
        legenda: null
      })
      .select("*")
      .single();

    if (error || !data) {
      await storage.remove([path]);
      throw new Error(`Não foi possível registrar a imagem: ${error?.message || "resposta vazia"}`);
    }
    return data as unknown as DocumentAttachment;
  }

  async signedUrl(path: string): Promise<string> {
    const { data, error } = await this.client.storage.from(DOCUMENTS_BUCKET).createSignedUrl(path, 60 * 60);
    if (error || !data?.signedUrl) throw new Error("Não foi possível carregar uma imagem do documento.");
    return data.signedUrl;
  }
}

