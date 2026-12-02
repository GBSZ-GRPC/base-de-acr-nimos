import type { JSONContent } from "@tiptap/core";
import type {
  AcronymRecord, AttachmentRepository, DocumentAcronymUsage, DocumentAttachment, DocumentRepository,
  DocumentRow, DocumentSummary, DocumentVersionRow, SaveDocumentInput
} from "./types";

const USER_KEY = "ccee-mariadb-user-v1";
const readCachedUser = (): { id: string; email: string; papel: string } | null => {
  try { return JSON.parse(localStorage.getItem(USER_KEY) || "null"); } catch { localStorage.removeItem(USER_KEY); return null; }
};

export class MariaDbApi {
  token: string | null = null;
  user: { id: string; email: string; papel: string } | null = readCachedUser();

  async request<T>(url: string, options: RequestInit = {}): Promise<T> {
    const headers = new Headers(options.headers);
    if (this.token) headers.set("Authorization", `Bearer ${this.token}`);
    if (options.body && !(options.body instanceof FormData)) headers.set("Content-Type", "application/json");
    const response = await fetch(url, { ...options, headers, credentials: "same-origin" });
    if (!response.ok) {
      const result = await response.json().catch(() => ({}));
      if (response.status === 401) {
        this.clear();
        window.dispatchEvent(new Event("mariadb:session-expired"));
      }
      if (response.status === 409 && result.error === "CONFLITO_VERSAO_DOCUMENTO") {
        throw new Error("Este documento foi alterado em outro dispositivo. Recarregue antes de continuar.");
      }
      throw new Error(result.error || `Falha na API (${response.status}).`);
    }
    return response.status === 204 ? undefined as T : response.json() as Promise<T>;
  }

  async login(email: string, password: string): Promise<void> {
    const result = await this.request<{ user: NonNullable<MariaDbApi["user"]> }>("/api/auth/login", {
      method: "POST", body: JSON.stringify({ email, password })
    });
    this.user = result.user;
    localStorage.setItem(USER_KEY, JSON.stringify(result.user));
  }

  clear(): void {
    this.token = null; this.user = null;
    localStorage.removeItem(USER_KEY);
  }

  async logout(): Promise<void> {
    try { await this.request<void>("/api/auth/logout", { method: "POST" }); } finally { this.clear(); }
  }
}

export class MariaDbDocumentRepository implements DocumentRepository {
  constructor(private readonly api: MariaDbApi) {}
  list(search = ""): Promise<DocumentSummary[]> { return this.api.request(`/api/documentos?q=${encodeURIComponent(search)}`); }
  get(id: string): Promise<DocumentRow> { return this.api.request(`/api/documentos/${encodeURIComponent(id)}`); }
  create(title: string): Promise<DocumentRow> { return this.api.request("/api/documentos", { method: "POST", body: JSON.stringify({ titulo: title }) }); }
  rename(id: string, title: string, lockVersion: number): Promise<DocumentRow> { return this.api.request(`/api/documentos/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ titulo: title, lock_version: lockVersion }) }); }
  duplicate(id: string, title: string): Promise<DocumentRow> { return this.api.request(`/api/documentos/${encodeURIComponent(id)}/duplicar`, { method: "POST", body: JSON.stringify({ titulo: title }) }); }
  remove(id: string, lockVersion: number): Promise<void> { return this.api.request(`/api/documentos/${encodeURIComponent(id)}?lock_version=${lockVersion}`, { method: "DELETE" }); }
  save(input: SaveDocumentInput): Promise<DocumentRow> { return this.api.request(`/api/documentos/${encodeURIComponent(input.id)}`, { method: "PUT", body: JSON.stringify({ titulo: input.title, conteudo: input.content, pasta_id: input.folderId, lock_version: input.lockVersion, schema_version: 1 }) }); }
  listVersions(id: string): Promise<DocumentVersionRow[]> { return this.api.request(`/api/documentos/${encodeURIComponent(id)}/versoes`); }
  checkpoint(id: string, lockVersion: number, reason = ""): Promise<DocumentRow> { return this.action(id, "checkpoint", { lock_version: lockVersion, motivo: reason }); }
  publish(id: string, lockVersion: number, reason = ""): Promise<DocumentRow> { return this.action(id, "publicar", { lock_version: lockVersion, motivo: reason }); }
  restore(id: string, version: number, lockVersion: number, reason = ""): Promise<DocumentRow> { return this.action(id, "restaurar", { numero: version, lock_version: lockVersion, motivo: reason }); }
  private action(id: string, endpoint: string, body: Record<string, unknown>): Promise<DocumentRow> { return this.api.request(`/api/documentos/${encodeURIComponent(id)}/${endpoint}`, { method: "POST", body: JSON.stringify(body) }); }
}

export class MariaDbAcronymRepository {
  constructor(private readonly api: MariaDbApi) {}
  listActive(): Promise<AcronymRecord[]> { return this.api.request("/api/acronimos"); }
  resolve(ids: string[]): Promise<AcronymRecord[]> { return this.api.request("/api/acronimos/resolver", { method: "POST", body: JSON.stringify({ ids }) }); }
  documentsUsing(id: string): Promise<DocumentAcronymUsage[]> { return this.api.request(`/api/acronimos/${encodeURIComponent(id)}/documentos`); }
}

export class MariaDbAttachmentRepository implements AttachmentRepository {
  constructor(private readonly api: MariaDbApi) {}
  async upload(documentId: string, _userId: string, file: File): Promise<DocumentAttachment> {
    const body = new FormData(); body.set("file", file); body.set("alt", file.name);
    return this.api.request(`/api/documentos/${encodeURIComponent(documentId)}/anexos`, { method: "POST", body });
  }
  async signedUrl(path: string): Promise<string> {
    const result = await this.api.request<{ url: string }>(`/api/anexos/${encodeURIComponent(path)}/url`);
    return result.url;
  }
}

export const mariaDbSession = (api: MariaDbApi) => api.user
  ? ({ access_token: "mariadb-cookie-session", token_type: "bearer", expires_in: 8 * 60 * 60, expires_at: Math.floor(Date.now() / 1000) + 8 * 60 * 60, refresh_token: "", user: { id: api.user.id, email: api.user.email } } as never)
  : null;

export type { JSONContent };
