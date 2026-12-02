import { Editor, type JSONContent } from "@tiptap/core";
import type { RealtimeChannel, Session, SupabaseClient } from "@supabase/supabase-js";
import { basicSetup, EditorView } from "codemirror";
import {
  AcronymCache,
  EMPTY_ACRONYM_FILTERS,
  SupabaseAcronymRepository,
  acronymFilterValues,
  filterAcronyms
} from "./acronyms";
import { DebouncedSaver, type SaveStateDetail } from "./autosave";
import { SupabaseAttachmentRepository } from "./attachments";
import { handleToolbarKeyboardNavigation } from "./accessibility";
import {
  canonicalizeDocument,
  collectAcronymReferences,
  countText,
  findTextOffsets,
  hydrateDocumentImages,
  normalizeAnchor,
  sanitizeLinkHref,
  sanitizePastedHtml
} from "./content";
import { ACRONYM_CACHE_UPDATED_EVENT, createEditorExtensions } from "./extensions";
import {
  FORMULA_SCHEMA_VERSION,
  catalogDependencySymbols,
  catalogPrimaryLatex,
  formulaAliases,
  renderCatalogCalculation,
  renderFormulaTemplate,
  renderKatex,
  slugFormulaAlias,
  validateFormula,
  type FormulaAttributes,
  type FormulaReferences
} from "./formula";
import { SupabaseDocumentRepository } from "./supabaseRepository";
import { MariaDbApi, MariaDbAcronymRepository, MariaDbAttachmentRepository, MariaDbDocumentRepository, mariaDbSession } from "./mariadbRepository";
import {
  createPrintDocument,
  diffDocumentLines,
  diffHtml,
  openPrintDocument,
  snapshotResolver
} from "./versioning";
import {
  EMPTY_DOCUMENT,
  type AcronymFilters,
  type AcronymRecord,
  type AttachmentRepository,
  type Database,
  type DocumentRepository,
  type DocumentRow,
  type DocumentSummary,
  type DocumentVersionRow
} from "./types";

const byId = <T extends HTMLElement>(id: string): T => {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Elemento obrigatório ausente: #${id}`);
  return element as T;
};

const formatDate = new Intl.DateTimeFormat("pt-BR", {
  dateStyle: "short",
  timeStyle: "short"
});

const normalize = (value: string): string => value
  .normalize("NFD")
  .replace(/[\u0300-\u036f]/g, "")
  .toLocaleLowerCase("pt-BR")
  .trim();

const cleanTitle = (value: string): string => value.replace(/\s+/g, " ").trim();

const isEditorContent = (value: unknown): value is JSONContent => {
  return Boolean(value && typeof value === "object" && (value as { type?: unknown }).type === "doc");
};

class DocumentsController {
  readonly #client: SupabaseClient<Database> | null;
  readonly #repository: DocumentRepository | null;
  readonly #attachments: AttachmentRepository | null;
  readonly #acronyms: SupabaseAcronymRepository | MariaDbAcronymRepository | null;
  readonly #mariaDbApi: MariaDbApi | null;
  readonly #acronymCache = new AcronymCache();
  readonly #editor: Editor;
  readonly #formulaEditor: EditorView;
  readonly #saver: DebouncedSaver<JSONContent>;
  #session: Session | null = null;
  #documents: DocumentSummary[] = [];
  #current: DocumentRow | null = null;
  #suppressEditorUpdate = false;
  #documentEpoch = 0;
  #titleDialogMode: "create" | "rename" = "create";
  #titleDialogDocument: DocumentSummary | null = null;
  #deleteDocument: DocumentSummary | null = null;
  #loadingDocuments = false;
  #readMode = false;
  #findCursor = 0;
  #acronymCatalog: AcronymRecord[] = [];
  #acronymResults: AcronymRecord[] = [];
  #acronymResultIndex = 0;
  #acronymFilters: AcronymFilters = { ...EMPTY_ACRONYM_FILTERS };
  #acronymTriggerRange: { from: number; to: number } | null = null;
  #acronymChannel: RealtimeChannel | null = null;
  #formulaEditPosition: number | null = null;
  #formulaEditType: "formulaInline" | "formulaBlock" = "formulaBlock";
  #formulaRefs: FormulaReferences = {};
  #formulaWhereOrder: string[] = [];
  #formulaHiddenRefs: string[] = [];
  #formulaSourceAcronymId: string | null = null;
  #suppressFormulaTextChange = false;
  #formulaAcronymResults: AcronymRecord[] = [];
  #versions: DocumentVersionRow[] = [];
  #selectedVersion: DocumentVersionRow | null = null;
  #versionAction: "checkpoint" | "publish" = "checkpoint";

  constructor() {
    const provider = window.ACRONYM_BACKEND_CONFIG?.provider;
    this.#mariaDbApi = provider === "mariadb" ? new MariaDbApi() : null;
    this.#client = provider === "supabase" ? window.getAcronymSupabaseClient?.() ?? null : null;
    this.#repository = this.#mariaDbApi ? new MariaDbDocumentRepository(this.#mariaDbApi) : this.#client ? new SupabaseDocumentRepository(this.#client) : null;
    this.#attachments = this.#mariaDbApi ? new MariaDbAttachmentRepository(this.#mariaDbApi) : this.#client ? new SupabaseAttachmentRepository(this.#client) : null;
    this.#acronyms = this.#mariaDbApi ? new MariaDbAcronymRepository(this.#mariaDbApi) : this.#client ? new SupabaseAcronymRepository(this.#client) : null;
    this.#editor = new Editor({
      element: byId<HTMLDivElement>("document-editor"),
      extensions: createEditorExtensions({ resolveAcronym: (id) => this.#acronymCache.get(id) }),
      content: EMPTY_DOCUMENT,
      editable: false,
      editorProps: {
        attributes: {
          "aria-label": "Texto do caderno",
          spellcheck: "true"
        },
        transformPastedHTML: sanitizePastedHtml
      },
      onUpdate: ({ editor }) => {
        if (this.#suppressEditorUpdate || !this.#current) return;
        this.#saver.schedule(canonicalizeDocument(editor.getJSON()));
        this.#renderEditorState();
      },
      onSelectionUpdate: () => this.#renderEditorState(),
      onTransaction: () => this.#renderEditorState()
    });
    this.#formulaEditor = new EditorView({
      doc: "",
      extensions: [
        basicSetup,
        EditorView.lineWrapping,
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            if (this.#formulaSourceAcronymId && !this.#suppressFormulaTextChange) {
              this.#formulaSourceAcronymId = null;
              byId<HTMLElement>("formula-editor-feedback").textContent = "O cálculo foi desvinculado do catálogo porque a expressão foi editada manualmente.";
              this.#renderFormulaSourceState();
            }
            this.#renderFormulaReferences();
            this.#renderFormulaPreview();
          }
        })
      ],
      parent: byId<HTMLDivElement>("formula-code-editor")
    });
    this.#saver = new DebouncedSaver({
      delayMs: 1200,
      save: (content) => this.#saveContent(content),
      onStateChange: (detail) => this.#renderSaveState(detail)
    });
  }

  async start(): Promise<void> {
    this.#bindEvents();
    this.#renderEditorState();
    window.addEventListener("mariadb:session-expired", () => {
      this.#session = null;
      void this.#handleSessionChange();
      this.#showAccessMessage("Sua sessão expirou. Entre novamente.", false);
    });
    if (this.#mariaDbApi && this.#repository) {
      this.#session = null;
      if (this.#mariaDbApi.user) {
        try {
          const response = await this.#mariaDbApi.request<{ user: { id: string; email: string; papel: string } }>("/api/auth/me");
          this.#mariaDbApi.user = response.user;
          this.#session = mariaDbSession(this.#mariaDbApi);
        } catch { this.#mariaDbApi.clear(); }
      }
      if (this.#session) await this.#handleSessionChange();
      else this.#showAccessMessage("Entre com seu e-mail e senha da plataforma.", false);
      this.#openInitialRoute();
      return;
    }
    if (!this.#client || !this.#repository) {
      this.#showAccessMessage("A conexão com o Supabase não está configurada neste ambiente.", false);
      this.#openInitialRoute();
      return;
    }

    const { data } = await this.#client.auth.getSession();
    this.#session = data.session;
    this.#client.auth.onAuthStateChange((_event, session) => {
      this.#session = session;
      void this.#handleSessionChange();
    });
    await this.#handleSessionChange();
    this.#startAcronymRealtime();
    this.#openInitialRoute();
  }

  #bindEvents(): void {
    document.querySelectorAll<HTMLElement>(".document-tool-group").forEach((group) => group.setAttribute("role", "group"));
    document.querySelectorAll<HTMLButtonElement>(".app-tab").forEach((tab) => {
      tab.addEventListener("click", () => this.#activateView(tab.dataset.view ?? "catalog", true));
    });
    byId<HTMLButtonElement>("toggle-documents-sidebar").addEventListener("click", () => {
      const layout = document.querySelector<HTMLElement>(".documents-layout");
      if (!layout) return;
      if (matchMedia("(max-width: 720px)").matches) {
        layout.classList.remove("mobile-sidebar-open");
        return;
      }
      const collapsed = layout.classList.toggle("sidebar-collapsed");
      const button = byId<HTMLButtonElement>("toggle-documents-sidebar");
      button.setAttribute("aria-expanded", String(!collapsed));
      button.setAttribute("aria-label", collapsed ? "Expandir lista de cadernos" : "Recolher lista de cadernos");
    });
    byId<HTMLButtonElement>("open-documents-sidebar").addEventListener("click", () => {
      document.querySelector(".documents-layout")?.classList.add("mobile-sidebar-open");
    });
    byId<HTMLButtonElement>("new-document").addEventListener("click", () => this.#openTitleDialog("create"));
    byId<HTMLInputElement>("document-search").addEventListener("input", () => this.#renderDocumentList());
    byId<HTMLElement>("document-list").addEventListener("click", (event) => this.#handleListClick(event));
    byId<HTMLButtonElement>("document-save-now").addEventListener("click", () => void this.#flushSave());
    byId<HTMLButtonElement>("document-checkpoint").addEventListener("click", () => void this.#openVersionAction("checkpoint"));
    byId<HTMLButtonElement>("document-publish").addEventListener("click", () => void this.#openVersionAction("publish"));
    byId<HTMLButtonElement>("document-history").addEventListener("click", () => void this.#openHistory());
    byId<HTMLButtonElement>("document-export-pdf").addEventListener("click", () => void this.#exportLatestVersion());
    byId<HTMLFormElement>("document-version-action-form").addEventListener("submit", (event) => void this.#submitVersionAction(event));
    byId<HTMLButtonElement>("cancel-document-version-action").addEventListener("click", () => byId<HTMLDialogElement>("document-version-action-dialog").close());
    byId<HTMLElement>("document-version-list").addEventListener("click", (event) => void this.#handleVersionListClick(event));
    byId<HTMLButtonElement>("close-document-history").addEventListener("click", () => byId<HTMLDialogElement>("document-history-dialog").close());
    byId<HTMLButtonElement>("close-document-history-footer").addEventListener("click", () => byId<HTMLDialogElement>("document-history-dialog").close());
    byId<HTMLFormElement>("documents-auth-form").addEventListener("submit", (event) => void this.#requestMagicLink(event));
    byId<HTMLButtonElement>("documents-sign-out").addEventListener("click", () => void this.#signOut());
    byId<HTMLFormElement>("document-title-form").addEventListener("submit", (event) => void this.#submitTitleDialog(event));
    byId<HTMLButtonElement>("cancel-document-title").addEventListener("click", () => byId<HTMLDialogElement>("document-title-dialog").close());
    byId<HTMLButtonElement>("cancel-document-delete").addEventListener("click", () => byId<HTMLDialogElement>("document-delete-dialog").close());
    byId<HTMLButtonElement>("confirm-document-delete").addEventListener("click", () => void this.#confirmDelete());
    const toolbar = byId<HTMLElement>("document-toolbar");
    toolbar.addEventListener("click", (event) => this.#handleToolbarClick(event));
    toolbar.addEventListener("keydown", (event) => handleToolbarKeyboardNavigation(toolbar, event));
    byId<HTMLSelectElement>("document-block-style").addEventListener("change", (event) => {
      const value = (event.currentTarget as HTMLSelectElement).value;
      const chain = this.#editor.chain().focus();
      if (value === "paragraph") chain.setParagraph().run();
      else chain.toggleHeading({ level: Number(value.replace("heading-", "")) as 1 | 2 | 3 | 4 | 5 | 6 }).run();
    });
    byId<HTMLSelectElement>("document-font-family").addEventListener("change", (event) => {
      const value = (event.currentTarget as HTMLSelectElement).value;
      const chain = this.#editor.chain().focus();
      if (value) chain.setFontFamily(value).run();
      else chain.unsetFontFamily().run();
    });
    const applyFontSize = (): void => {
      const input = byId<HTMLInputElement>("document-font-size");
      const value = Math.min(72, Math.max(8, Number(input.value) || 12));
      input.value = String(value);
      this.#editor.chain().focus().setFontSize(`${value}pt`).run();
    };
    byId<HTMLInputElement>("document-font-size").addEventListener("change", applyFontSize);
    byId<HTMLInputElement>("document-font-size").addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        applyFontSize();
      }
    });
    byId<HTMLSelectElement>("document-line-height").addEventListener("change", (event) => {
      this.#editor.chain().focus().setLineHeight((event.currentTarget as HTMLSelectElement).value).run();
    });
    byId<HTMLSelectElement>("document-paragraph-spacing").addEventListener("change", (event) => {
      this.#setBlockAttributes({ paragraphSpacing: (event.currentTarget as HTMLSelectElement).value });
    });
    byId<HTMLSelectElement>("document-numbering-style").addEventListener("change", (event) => {
      this.#editor.chain().focus().updateAttributes("orderedList", {
        listStyle: (event.currentTarget as HTMLSelectElement).value
      }).run();
    });
    byId<HTMLInputElement>("document-text-color").addEventListener("input", (event) => {
      this.#editor.chain().focus().setColor((event.currentTarget as HTMLInputElement).value).run();
    });
    byId<HTMLInputElement>("document-highlight-color").addEventListener("input", (event) => {
      this.#editor.chain().focus().setHighlight({ color: (event.currentTarget as HTMLInputElement).value }).run();
    });
    byId<HTMLInputElement>("document-image-input").addEventListener("change", (event) => {
      const files = (event.currentTarget as HTMLInputElement).files;
      if (files?.length) void this.#uploadImages(Array.from(files));
      (event.currentTarget as HTMLInputElement).value = "";
    });
    byId<HTMLSelectElement>("document-image-width").addEventListener("change", (event) => {
      this.#editor.chain().focus().updateAttributes("image", {
        width: Number((event.currentTarget as HTMLSelectElement).value)
      }).run();
    });
    byId<HTMLElement>("document-editor").addEventListener("paste", (event) => this.#handleImagePaste(event as ClipboardEvent));
    byId<HTMLElement>("document-editor").addEventListener("dragover", (event) => {
      if ((event as DragEvent).dataTransfer?.types.includes("Files")) event.preventDefault();
    });
    byId<HTMLElement>("document-editor").addEventListener("drop", (event) => this.#handleImageDrop(event as DragEvent));
    byId<HTMLElement>("document-editor").addEventListener("keyup", (event) => {
      if ((event as KeyboardEvent).key !== "@" || this.#readMode || !this.#current) return;
      const to = this.#editor.state.selection.from;
      this.#acronymTriggerRange = { from: Math.max(1, to - 1), to };
      this.#openAcronymSelector();
    });
    byId<HTMLElement>("document-editor").addEventListener("click", (event) => {
      const formula = (event.target as HTMLElement).closest<HTMLElement>("[data-formula-ref]");
      if (formula?.dataset.formulaId && !this.#readMode) {
        this.#openFormulaFromDocument(formula.dataset.formulaId);
        return;
      }
      const reference = (event.target as HTMLElement).closest<HTMLElement>("[data-acronym-ref]");
      if (reference?.dataset.acronymId) void this.#openAcronymDetails(reference.dataset.acronymId);
    });
    byId<HTMLElement>("document-editor").addEventListener("keydown", (event) => {
      const keyboardEvent = event as KeyboardEvent;
      if (keyboardEvent.key !== "Enter" && keyboardEvent.key !== " ") return;
      const formula = (keyboardEvent.target as HTMLElement).closest<HTMLElement>("[data-formula-ref]");
      if (!formula?.dataset.formulaId || this.#readMode) return;
      keyboardEvent.preventDefault();
      this.#openFormulaFromDocument(formula.dataset.formulaId);
    });
    byId<HTMLElement>("document-slash-menu").addEventListener("click", (event) => this.#handleSlashCommand(event));
    byId<HTMLElement>("document-toc").addEventListener("click", (event) => this.#handleTocClick(event));
    byId<HTMLFormElement>("document-link-form").addEventListener("submit", (event) => this.#submitLink(event));
    byId<HTMLButtonElement>("cancel-document-link").addEventListener("click", () => byId<HTMLDialogElement>("document-link-dialog").close());
    byId<HTMLFormElement>("document-find-form").addEventListener("submit", (event) => {
      event.preventDefault();
      this.#findNext();
    });
    byId<HTMLButtonElement>("document-replace-one").addEventListener("click", () => this.#replaceOne());
    byId<HTMLButtonElement>("document-replace-all").addEventListener("click", () => this.#replaceAll());
    byId<HTMLButtonElement>("close-document-find").addEventListener("click", () => byId<HTMLDialogElement>("document-find-dialog").close());
    byId<HTMLInputElement>("acronym-selector-search").addEventListener("input", () => this.#renderAcronymSelector());
    byId<HTMLElement>("acronym-selector-filters").addEventListener("change", (event) => {
      const select = (event.target as HTMLElement).closest<HTMLSelectElement>("select[data-acronym-filter]");
      if (!select?.dataset.acronymFilter) return;
      this.#acronymFilters[select.dataset.acronymFilter as keyof AcronymFilters] = select.value;
      this.#renderAcronymSelector();
    });
    byId<HTMLButtonElement>("reset-acronym-selector").addEventListener("click", () => this.#resetAcronymSelector());
    byId<HTMLElement>("acronym-selector-results").addEventListener("click", (event) => {
      const button = (event.target as HTMLElement).closest<HTMLButtonElement>("button[data-acronym-result]");
      if (!button?.dataset.acronymResult) return;
      const index = this.#acronymResults.findIndex((item) => item.id === button.dataset.acronymResult);
      if (index >= 0) {
        this.#acronymResultIndex = index;
        this.#renderAcronymSelector();
      }
    });
    byId<HTMLElement>("acronym-selector-results").addEventListener("dblclick", () => this.#insertSelectedAcronym());
    byId<HTMLInputElement>("acronym-selector-search").addEventListener("keydown", (event) => this.#handleAcronymSelectorKey(event));
    byId<HTMLButtonElement>("insert-selected-acronym").addEventListener("click", () => this.#insertSelectedAcronym());
    byId<HTMLButtonElement>("close-acronym-selector").addEventListener("click", () => byId<HTMLDialogElement>("acronym-selector-dialog").close());
    byId<HTMLDialogElement>("acronym-selector-dialog").addEventListener("close", () => { this.#acronymTriggerRange = null; });
    byId<HTMLButtonElement>("close-acronym-details").addEventListener("click", () => byId<HTMLDialogElement>("acronym-details-dialog").close());
    byId<HTMLFormElement>("formula-editor-form").addEventListener("submit", (event) => this.#submitFormula(event));
    byId<HTMLButtonElement>("close-formula-editor").addEventListener("click", () => byId<HTMLDialogElement>("formula-editor-dialog").close());
    byId<HTMLButtonElement>("cancel-formula-editor").addEventListener("click", () => byId<HTMLDialogElement>("formula-editor-dialog").close());
    byId<HTMLSelectElement>("formula-display").addEventListener("change", () => this.#renderFormulaPreview());
    byId<HTMLElement>("formula-editor-dialog").addEventListener("click", (event) => {
      const insert = (event.target as HTMLElement).closest<HTMLButtonElement>("button[data-formula-insert]");
      if (insert?.dataset.formulaInsert) this.#insertFormulaText(insert.dataset.formulaInsert);
    });
    byId<HTMLInputElement>("formula-acronym-search").addEventListener("input", () => this.#renderFormulaAcronymSelector());
    byId<HTMLSelectElement>("formula-acronym-results").addEventListener("change", () => this.#selectFormulaAcronym());
    byId<HTMLSelectElement>("formula-acronym-results").addEventListener("dblclick", () => this.#addFormulaReference());
    byId<HTMLButtonElement>("add-formula-reference").addEventListener("click", () => this.#addFormulaReference());
    byId<HTMLButtonElement>("use-full-acronym-calculation").addEventListener("click", () => this.#useFullAcronymCalculation());
    byId<HTMLButtonElement>("clear-formula-source").addEventListener("click", () => this.#clearFormulaSource());
    byId<HTMLElement>("formula-reference-list").addEventListener("click", (event) => this.#handleFormulaReferenceAction(event));
    window.addEventListener(ACRONYM_CACHE_UPDATED_EVENT, () => {
      if (!byId<HTMLDialogElement>("formula-editor-dialog").open) return;
      this.#renderFormulaAcronymSelector();
      if (this.#formulaSourceAcronymId) {
        const source = this.#acronymCache.get(this.#formulaSourceAcronymId);
        if (source) this.#setFormulaText(catalogPrimaryLatex(source));
      }
      this.#renderFormulaReferences();
      this.#renderFormulaSourceState();
      this.#renderFormulaPreview();
    });
    document.addEventListener("click", (event) => {
      const target = event.target as Node;
      document.querySelectorAll<HTMLDetailsElement>(".document-actions[open]").forEach((details) => {
        if (!details.contains(target)) details.open = false;
      });
    });
    document.addEventListener("keydown", (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLocaleLowerCase() === "s" && this.#isDocumentsView()) {
        event.preventDefault();
        void this.#flushSave();
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLocaleLowerCase() === "f" && this.#isDocumentsView()) {
        event.preventDefault();
        this.#openFindDialog();
      }
    });
    window.addEventListener("beforeunload", (event) => {
      if (!this.#saver.hasPendingChanges()) return;
      event.preventDefault();
      event.returnValue = "";
    });
  }

  #openInitialRoute(): void {
    const params = new URLSearchParams(location.search);
    if (params.get("view") === "documents") this.#activateView("documents", false);
  }

  #activateView(view: string, updateRoute: boolean): void {
    const isDocuments = view === "documents";
    byId<HTMLElement>("documents-view").hidden = !isDocuments;
    document.body.classList.toggle("documents-mode", isDocuments);
    if (isDocuments) {
      byId<HTMLElement>("catalog-view").hidden = true;
      byId<HTMLElement>("maintenance-view").hidden = true;
      document.querySelectorAll<HTMLButtonElement>(".app-tab").forEach((tab) => {
        const active = tab.dataset.view === "documents";
        tab.classList.toggle("active", active);
        tab.toggleAttribute("aria-current", active);
      });
      document.title = "Cadernos — Localizador CCEE";
      if (this.#session && !this.#documents.length) void this.#loadDocuments();
    } else if (this.#saver.hasPendingChanges()) {
      void this.#flushSave();
    }

    if (!updateRoute) return;
    const url = new URL(location.href);
    if (isDocuments) url.searchParams.set("view", "documents");
    else if (view === "maintenance") url.searchParams.set("view", "maintenance");
    else url.searchParams.delete("view");
    if (!isDocuments) url.searchParams.delete("documento");
    history.replaceState(null, "", url);
  }

  #isDocumentsView(): boolean {
    return !byId<HTMLElement>("documents-view").hidden;
  }

  async #handleSessionChange(): Promise<void> {
    this.#editor.setEditable(Boolean(this.#session) && (this.#session?.user as (Session["user"] & { papel?: string }) | undefined)?.papel !== "leitor" && !this.#readMode);
    if (!this.#session) {
      this.#documents = [];
      this.#current = null;
      this.#documentEpoch += 1;
      this.#saver.cancel();
      this.#renderDocumentList();
      this.#renderCurrentDocument();
      this.#showAccessMessage("Use um e-mail autorizado na manutenção de acrônimos.", false);
      return;
    }
    this.#hideAccessMessage();
    byId<HTMLButtonElement>("new-document").disabled = (this.#session.user as Session["user"] & { papel?: string }).papel === "leitor";
    await Promise.all([this.#loadDocuments(), this.#loadAcronymCatalog()]);
  }

  async #loadDocuments(): Promise<void> {
    if (!this.#repository || !this.#session || this.#loadingDocuments) return;
    this.#loadingDocuments = true;
    try {
      this.#documents = await this.#repository.list();
      this.#hideAccessMessage();
      this.#renderDocumentList();
      const requestedId = new URLSearchParams(location.search).get("documento");
      if (requestedId && this.#documents.some((item) => item.id === requestedId)) {
        await this.#selectDocument(requestedId);
      } else if (this.#current && !this.#documents.some((item) => item.id === this.#current?.id)) {
        this.#current = null;
        this.#renderCurrentDocument();
      }
    } catch (error) {
      this.#showAccessMessage(this.#errorMessage(error), true);
    } finally {
      this.#loadingDocuments = false;
    }
  }

  #renderDocumentList(): void {
    const query = normalize(byId<HTMLInputElement>("document-search").value);
    const rows = this.#documents.filter((document) => !query || normalize(document.titulo).includes(query));
    byId<HTMLElement>("document-count").textContent = String(rows.length);
    byId<HTMLElement>("document-list-empty").hidden = rows.length > 0;
    const list = byId<HTMLElement>("document-list");
    list.replaceChildren();
    const fragment = document.createDocumentFragment();
    for (const document of rows) {
      const item = documentNode("article", "document-list-item");
      item.classList.toggle("active", document.id === this.#current?.id);

      const open = documentNode("button", "document-open-button") as HTMLButtonElement;
      open.type = "button";
      open.dataset.openDocument = document.id;
      open.setAttribute("aria-current", document.id === this.#current?.id ? "page" : "false");
      const title = documentNode("strong");
      title.textContent = document.titulo;
      const author = documentNode("span");
      author.textContent = `Autor: ${this.#authorLabel(document.autor_id)}`;
      const updated = documentNode("small");
      updated.textContent = `Editado em ${this.#safeDate(document.atualizado_em)}`;
      open.append(title, author, updated);

      const actions = documentNode("details", "document-actions") as HTMLDetailsElement;
      const summary = documentNode("summary");
      summary.setAttribute("aria-label", `Ações de ${document.titulo}`);
      summary.textContent = "•••";
      const menu = documentNode("div", "document-actions-menu");
      menu.append(
        this.#actionButton("Renomear", "renameDocument", document.id),
        this.#actionButton("Duplicar", "duplicateDocument", document.id),
        this.#actionButton("Excluir", "deleteDocument", document.id, true)
      );
      actions.append(summary, menu);
      item.append(open, actions);
      fragment.append(item);
    }
    list.append(fragment);
  }

  #actionButton(label: string, action: string, id: string, danger = false): HTMLButtonElement {
    const button = documentNode("button", danger ? "danger" : "") as HTMLButtonElement;
    button.type = "button";
    button.dataset[action] = id;
    button.textContent = label;
    return button;
  }

  async #handleListClick(event: Event): Promise<void> {
    const target = event.target as HTMLElement;
    const open = target.closest<HTMLElement>("[data-open-document]");
    if (open?.dataset.openDocument) {
      await this.#selectDocument(open.dataset.openDocument);
      document.querySelector(".documents-layout")?.classList.remove("mobile-sidebar-open");
      return;
    }
    const rename = target.closest<HTMLElement>("[data-rename-document]");
    if (rename?.dataset.renameDocument) {
      const document = this.#findSummary(rename.dataset.renameDocument);
      if (document) this.#openTitleDialog("rename", document);
      return;
    }
    const duplicate = target.closest<HTMLElement>("[data-duplicate-document]");
    if (duplicate?.dataset.duplicateDocument) {
      await this.#duplicateDocument(duplicate.dataset.duplicateDocument);
      return;
    }
    const remove = target.closest<HTMLElement>("[data-delete-document]");
    if (remove?.dataset.deleteDocument) this.#openDeleteDialog(remove.dataset.deleteDocument);
  }

  async #selectDocument(id: string): Promise<void> {
    if (!this.#repository || this.#current?.id === id) return;
    if (!(await this.#flushBeforeNavigation())) return;
    const epoch = ++this.#documentEpoch;
    try {
      const document = await this.#repository.get(id);
      if (epoch !== this.#documentEpoch) return;
      this.#current = document;
      this.#versions = [];
      this.#selectedVersion = null;
      await this.#setEditorContent(document.conteudo);
      if (epoch !== this.#documentEpoch) return;
      this.#renderCurrentDocument();
      this.#renderDocumentList();
      this.#setDocumentRoute(document.id);
      this.#renderSaveState({ state: "saved" });
    } catch (error) {
      this.#toast(this.#errorMessage(error));
    }
  }

  async #setEditorContent(content: unknown): Promise<void> {
    const valid = isEditorContent(content) ? content : EMPTY_DOCUMENT;
    let hydrated = valid;
    if (this.#attachments) {
      try {
        hydrated = await hydrateDocumentImages(valid, (path) => this.#attachments!.signedUrl(path));
      } catch (error) {
        this.#toast(this.#errorMessage(error));
      }
    }
    this.#suppressEditorUpdate = true;
    this.#editor.commands.setContent(hydrated, { emitUpdate: false });
    this.#suppressEditorUpdate = false;
    await this.#resolveDocumentAcronyms(valid);
    this.#renderEditorState();
  }

  #renderCurrentDocument(): void {
    const panel = byId<HTMLElement>("document-editor-panel");
    const empty = byId<HTMLElement>("document-empty-state");
    panel.hidden = !this.#current;
    empty.hidden = Boolean(this.#current) || !byId<HTMLElement>("documents-auth").hidden;
    if (!this.#current) return;
    byId<HTMLElement>("document-title").textContent = this.#current.titulo;
    const status = this.#current.status === "publicado" ? "Publicado" : "Rascunho";
    const eyebrow = byId<HTMLElement>("document-editor-panel").querySelector<HTMLElement>(".document-heading .eyebrow");
    if (eyebrow) {
      eyebrow.textContent = status;
      eyebrow.dataset.status = this.#current.status;
    }
    byId<HTMLElement>("document-meta").textContent = `Versão ${this.#current.versao_atual || "—"} · Autor: ${this.#authorLabel(this.#current.autor_id)} · Última edição: ${this.#safeDate(this.#current.atualizado_em)}`;
    byId<HTMLButtonElement>("document-export-pdf").disabled = this.#current.versao_atual < 1;
  }

  async #saveContent(content: JSONContent): Promise<void> {
    if (!this.#repository || !this.#current) return;
    const target = this.#current;
    const epoch = this.#documentEpoch;
    const saved = await this.#repository.save({
      id: target.id,
      title: target.titulo,
      content,
      folderId: target.pasta_id,
      lockVersion: target.lock_version
    });
    if (epoch !== this.#documentEpoch || this.#current?.id !== saved.id) return;
    this.#current = saved;
    this.#upsertSummary(saved);
    this.#renderCurrentDocument();
    this.#renderDocumentList();
  }

  async #flushSave(): Promise<void> {
    try {
      await this.#saver.flush();
    } catch (error) {
      this.#toast(this.#errorMessage(error));
    }
  }

  async #flushBeforeNavigation(): Promise<boolean> {
    if (!this.#saver.hasPendingChanges()) return true;
    try {
      await this.#saver.flush();
      return true;
    } catch (error) {
      this.#toast(`${this.#errorMessage(error)} A troca de documento foi cancelada.`);
      return false;
    }
  }

  #renderSaveState(detail: SaveStateDetail): void {
    const element = byId<HTMLElement>("document-save-state");
    const labels = {
      idle: "Sem alterações",
      pending: "Alterações pendentes",
      saving: "Salvando...",
      saved: "Salvo",
      error: "Erro ao salvar",
      conflict: "Conflito de edição"
    } as const;
    element.className = `document-save-state ${detail.state}`;
    element.textContent = detail.state === "conflict"
      ? "Conflito de edição — recarregue para comparar; suas alterações continuam pendentes."
      : labels[detail.state];
    element.title = detail.message ?? "";
  }

  #openTitleDialog(mode: "create" | "rename", document: DocumentSummary | null = null): void {
    if (!this.#session) {
      this.#toast("Entre com uma conta autorizada para criar documentos.");
      return;
    }
    this.#titleDialogMode = mode;
    this.#titleDialogDocument = document;
    byId<HTMLElement>("document-title-dialog-heading").textContent = mode === "create" ? "Novo documento" : "Renomear documento";
    byId<HTMLInputElement>("document-title-input").value = mode === "rename" ? document?.titulo ?? "" : "Sem título";
    byId<HTMLElement>("document-title-feedback").textContent = "";
    const dialog = byId<HTMLDialogElement>("document-title-dialog");
    dialog.showModal();
    queueMicrotask(() => byId<HTMLInputElement>("document-title-input").select());
  }

  async #submitTitleDialog(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (!this.#repository) return;
    const title = cleanTitle(byId<HTMLInputElement>("document-title-input").value);
    const feedback = byId<HTMLElement>("document-title-feedback");
    if (!title) {
      feedback.textContent = "Informe um título.";
      return;
    }
    try {
      if (this.#titleDialogMode === "create") {
        if (!(await this.#flushBeforeNavigation())) return;
        const created = await this.#repository.create(title);
        this.#upsertSummary(created);
        byId<HTMLDialogElement>("document-title-dialog").close();
        await this.#selectDocument(created.id);
        this.#toast("Documento criado.");
      } else if (this.#titleDialogDocument) {
        if (!(await this.#flushBeforeNavigation())) return;
        const currentSummary = this.#findSummary(this.#titleDialogDocument.id);
        if (!currentSummary) throw new Error("O documento não está mais disponível.");
        const renamed = await this.#repository.rename(
          this.#titleDialogDocument.id,
          title,
          currentSummary.lock_version
        );
        if (this.#current?.id === renamed.id) this.#current = renamed;
        this.#upsertSummary(renamed);
        this.#renderCurrentDocument();
        this.#renderDocumentList();
        byId<HTMLDialogElement>("document-title-dialog").close();
        this.#toast("Documento renomeado.");
      }
    } catch (error) {
      feedback.textContent = this.#errorMessage(error);
    }
  }

  async #duplicateDocument(id: string): Promise<void> {
    if (!this.#repository) return;
    const source = this.#findSummary(id);
    if (!source) return;
    try {
      if (this.#current?.id === id && !(await this.#flushBeforeNavigation())) return;
      const duplicate = await this.#repository.duplicate(id, `${source.titulo} (cópia)`);
      this.#upsertSummary(duplicate);
      this.#renderDocumentList();
      await this.#selectDocument(duplicate.id);
      this.#toast("Documento duplicado.");
    } catch (error) {
      this.#toast(this.#errorMessage(error));
    }
  }

  #openDeleteDialog(id: string): void {
    const document = this.#findSummary(id);
    if (!document) return;
    this.#deleteDocument = document;
    byId<HTMLElement>("document-delete-message").textContent = `“${document.titulo}” deixará de aparecer na lista. Esta ação não apaga o histórico do banco.`;
    byId<HTMLDialogElement>("document-delete-dialog").showModal();
  }

  async #confirmDelete(): Promise<void> {
    if (!this.#repository || !this.#deleteDocument) return;
    const target = this.#deleteDocument;
    try {
      if (this.#current?.id === target.id && !(await this.#flushBeforeNavigation())) return;
      const currentVersion = this.#documents.find((item) => item.id === target.id)?.lock_version ?? target.lock_version;
      await this.#repository.remove(target.id, currentVersion);
      this.#documents = this.#documents.filter((item) => item.id !== target.id);
      if (this.#current?.id === target.id) {
        this.#current = null;
        this.#documentEpoch += 1;
        this.#saver.cancel();
        this.#setEditorContent(EMPTY_DOCUMENT);
        this.#setDocumentRoute(null);
        this.#renderCurrentDocument();
      }
      this.#renderDocumentList();
      byId<HTMLDialogElement>("document-delete-dialog").close();
      this.#deleteDocument = null;
      this.#toast("Documento excluído.");
    } catch (error) {
      this.#toast(this.#errorMessage(error));
    }
  }

  #handleToolbarClick(event: Event): void {
    const textColor = (event.target as HTMLElement).closest<HTMLButtonElement>("button[data-text-color]");
    if (textColor?.dataset.textColor) {
      this.#editor.chain().focus().setColor(textColor.dataset.textColor).run();
      textColor.closest("details")?.removeAttribute("open");
      return;
    }
    const highlightColor = (event.target as HTMLElement).closest<HTMLButtonElement>("button[data-highlight-color]");
    if (highlightColor?.dataset.highlightColor) {
      this.#editor.chain().focus().setHighlight({ color: highlightColor.dataset.highlightColor }).run();
      highlightColor.closest("details")?.removeAttribute("open");
      return;
    }
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>("button[data-editor-command]");
    const command = button?.dataset.editorCommand;
    if (!command || button.disabled) return;
    const chain = this.#editor.chain().focus();
    switch (command) {
      case "undo": chain.undo().run(); break;
      case "redo": chain.redo().run(); break;
      case "bold": chain.toggleBold().run(); break;
      case "italic": chain.toggleItalic().run(); break;
      case "underline": chain.toggleUnderline().run(); break;
      case "strike": chain.toggleStrike().run(); break;
      case "subscript": chain.toggleSubscript().run(); break;
      case "superscript": chain.toggleSuperscript().run(); break;
      case "clear-format":
        chain.unsetAllMarks().clearNodes().unsetTextAlign().run();
        this.#setBlockAttributes({ indent: 0, paragraphSpacing: null, anchorId: null });
        break;
      case "align-left": chain.setTextAlign("left").run(); break;
      case "align-center": chain.setTextAlign("center").run(); break;
      case "align-right": chain.setTextAlign("right").run(); break;
      case "align-justify": chain.setTextAlign("justify").run(); break;
      case "bullet-list": chain.toggleBulletList().run(); break;
      case "ordered-list": chain.toggleOrderedList().run(); break;
      case "task-list": chain.toggleTaskList().run(); break;
      case "blockquote": chain.toggleBlockquote().run(); break;
      case "callout": chain.insertContent({ type: "callout", content: [{ type: "paragraph" }] }).run(); break;
      case "horizontal-rule": chain.setHorizontalRule().run(); break;
      case "page-break": chain.insertContent({ type: "pageBreak" }).run(); break;
      case "indent-more": this.#changeIndent(1); break;
      case "indent-less": this.#changeIndent(-1); break;
      case "link": this.#openLinkDialog(); break;
      case "unlink": chain.unsetLink().run(); break;
      case "anchor": this.#setAnchor(); break;
      case "insert-table": chain.insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(); break;
      case "table-row-before": chain.addRowBefore().run(); break;
      case "table-row-after": chain.addRowAfter().run(); break;
      case "table-row-delete": chain.deleteRow().run(); break;
      case "table-column-before": chain.addColumnBefore().run(); break;
      case "table-column-after": chain.addColumnAfter().run(); break;
      case "table-column-delete": chain.deleteColumn().run(); break;
      case "table-merge": chain.mergeCells().run(); break;
      case "table-split": chain.splitCell().run(); break;
      case "table-header": chain.toggleHeaderRow().run(); break;
      case "table-delete": chain.deleteTable().run(); break;
      case "upload-image": byId<HTMLInputElement>("document-image-input").click(); break;
      case "acronym": this.#openAcronymSelector(); break;
      case "formula": this.#openFormulaEditor(); break;
      case "image-left": chain.updateAttributes("image", { align: "left" }).run(); break;
      case "image-center": chain.updateAttributes("image", { align: "center" }).run(); break;
      case "image-right": chain.updateAttributes("image", { align: "right" }).run(); break;
      case "image-caption": this.#editImageCaption(); break;
      case "image-alt": this.#editImageAlt(); break;
      case "find": this.#openFindDialog(); break;
      case "read-mode": void this.#toggleReadMode(); break;
      case "print": window.print(); break;
    }
    this.#renderEditorState();
  }

  async #openVersionAction(action: "checkpoint" | "publish"): Promise<void> {
    if (!this.#current || !this.#repository) return;
    if (!(await this.#flushBeforeNavigation())) return;
    this.#versionAction = action;
    const publish = action === "publish";
    byId<HTMLElement>("document-version-action-title").textContent = publish ? "Publicar documento" : "Criar versão";
    byId<HTMLElement>("document-version-action-copy").textContent = publish
      ? "A publicação cria uma versão imutável com um retrato dos acrônimos usados."
      : "O estado atual será preservado como checkpoint imutável no histórico.";
    byId<HTMLButtonElement>("confirm-document-version-action").textContent = publish ? "Publicar" : "Criar versão";
    byId<HTMLTextAreaElement>("document-version-reason").value = "";
    byId<HTMLElement>("document-version-action-feedback").textContent = "";
    byId<HTMLDialogElement>("document-version-action-dialog").showModal();
  }

  async #submitVersionAction(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (!this.#current || !this.#repository) return;
    const feedback = byId<HTMLElement>("document-version-action-feedback");
    const button = byId<HTMLButtonElement>("confirm-document-version-action");
    const reason = byId<HTMLTextAreaElement>("document-version-reason").value.trim();
    button.disabled = true;
    feedback.textContent = "";
    try {
      if (!(await this.#flushBeforeNavigation())) return;
      const current = this.#current;
      const saved = this.#versionAction === "publish"
        ? await this.#repository.publish(current.id, current.lock_version, reason)
        : await this.#repository.checkpoint(current.id, current.lock_version, reason);
      this.#current = saved;
      this.#upsertSummary(saved);
      this.#versions = [];
      this.#selectedVersion = null;
      this.#renderCurrentDocument();
      this.#renderDocumentList();
      byId<HTMLDialogElement>("document-version-action-dialog").close();
      this.#toast(this.#versionAction === "publish" ? `Documento publicado na versão ${saved.versao_atual}.` : `Versão ${saved.versao_atual} criada.`);
    } catch (error) {
      feedback.textContent = this.#errorMessage(error);
    } finally {
      button.disabled = false;
    }
  }

  async #openHistory(): Promise<void> {
    if (!this.#current || !this.#repository) return;
    if (!(await this.#flushBeforeNavigation())) return;
    byId<HTMLElement>("document-history-title").textContent = `Histórico — ${this.#current.titulo}`;
    byId<HTMLElement>("document-history-feedback").textContent = "Carregando versões…";
    byId<HTMLElement>("document-version-placeholder").hidden = false;
    byId<HTMLElement>("document-version-preview").hidden = true;
    byId<HTMLElement>("document-version-diff").hidden = true;
    const dialog = byId<HTMLDialogElement>("document-history-dialog");
    dialog.showModal();
    try {
      this.#versions = await this.#repository.listVersions(this.#current.id);
      this.#selectedVersion = null;
      this.#renderVersionList();
      byId<HTMLElement>("document-history-feedback").textContent = "";
      if (this.#versions[0]) await this.#previewVersion(this.#versions[0]);
    } catch (error) {
      byId<HTMLElement>("document-history-feedback").textContent = this.#errorMessage(error);
    }
  }

  #renderVersionList(): void {
    const list = byId<HTMLElement>("document-version-list");
    list.replaceChildren();
    byId<HTMLElement>("document-version-empty").hidden = this.#versions.length > 0;
    for (const version of this.#versions) {
      const item = documentNode("article", "document-version-item");
      item.classList.toggle("selected", version.numero === this.#selectedVersion?.numero);
      const select = documentNode("button") as HTMLButtonElement;
      select.type = "button";
      select.dataset.previewVersion = String(version.numero);
      const number = documentNode("span", "document-version-number");
      number.textContent = `v${version.numero}`;
      const title = documentNode("strong");
      title.textContent = version.tipo === "publicacao" ? "Publicação" : version.tipo === "restauracao" ? "Restauração" : "Checkpoint";
      const meta = documentNode("small");
      meta.textContent = `${this.#safeDate(version.criado_em)}${version.motivo ? ` · ${version.motivo}` : ""}`;
      select.append(number, title, meta);

      const actions = documentNode("div", "document-version-item-actions");
      actions.append(
        this.#versionButton("Visualizar", "previewVersion", version.numero),
        this.#versionButton("Comparar", "compareVersion", version.numero),
        this.#versionButton("PDF", "exportVersion", version.numero),
        this.#versionButton("Restaurar", "restoreVersion", version.numero, true)
      );
      item.append(select, actions);
      list.append(item);
    }
  }

  #versionButton(label: string, action: string, version: number, danger = false): HTMLButtonElement {
    const button = documentNode("button", danger ? "danger" : "") as HTMLButtonElement;
    button.type = "button";
    button.dataset[action] = String(version);
    button.textContent = label;
    return button;
  }

  async #handleVersionListClick(event: Event): Promise<void> {
    const target = event.target as HTMLElement;
    const action = (name: string): number | null => {
      const element = target.closest<HTMLElement>(`[data-${name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}]`);
      const value = element?.dataset[name];
      return value ? Number(value) : null;
    };
    const preview = action("previewVersion");
    if (preview !== null) {
      const version = this.#findVersion(preview);
      if (version) await this.#previewVersion(version);
      return;
    }
    const compare = action("compareVersion");
    if (compare !== null) {
      const version = this.#findVersion(compare);
      if (version) this.#compareVersion(version);
      return;
    }
    const exportNumber = action("exportVersion");
    if (exportNumber !== null) {
      const version = this.#findVersion(exportNumber);
      if (version) await this.#exportVersion(version);
      return;
    }
    const restore = action("restoreVersion");
    if (restore !== null) {
      const version = this.#findVersion(restore);
      if (version) await this.#restoreVersion(version);
    }
  }

  #findVersion(number: number): DocumentVersionRow | null {
    return this.#versions.find((version) => version.numero === number) ?? null;
  }

  async #previewVersion(version: DocumentVersionRow): Promise<void> {
    this.#selectedVersion = version;
    this.#renderVersionList();
    byId<HTMLElement>("document-version-placeholder").hidden = true;
    byId<HTMLElement>("document-version-diff").hidden = true;
    const preview = byId<HTMLElement>("document-version-preview");
    preview.hidden = false;
    preview.innerHTML = `<header class="document-version-preview-header"><h4></h4><p></p></header><div class="document-version-render"></div>`;
    preview.querySelector<HTMLElement>("h4")!.textContent = version.titulo;
    preview.querySelector<HTMLElement>("p")!.textContent = `Versão ${version.numero} · ${this.#safeDate(version.criado_em)} · ${version.motivo ?? "Sem motivo informado"}`;
    preview.querySelector<HTMLElement>(".document-version-render")!.innerHTML = await this.#renderVersionHtml(version);
  }

  #compareVersion(version: DocumentVersionRow): void {
    if (!this.#current) return;
    this.#selectedVersion = version;
    this.#renderVersionList();
    byId<HTMLElement>("document-version-placeholder").hidden = true;
    byId<HTMLElement>("document-version-preview").hidden = true;
    const diff = byId<HTMLElement>("document-version-diff");
    diff.hidden = false;
    const currentSnapshot = Object.fromEntries(this.#acronymCatalog.map((record) => [record.id, record]));
    const lines = diffDocumentLines(
      version.conteudo,
      canonicalizeDocument(this.#editor.getJSON()),
      version.snapshot_acronimos,
      currentSnapshot
    );
    const changed = lines.filter((line) => line.kind !== "same").length;
    diff.innerHTML = `<h4>Versão ${version.numero} × rascunho atual</h4><p>${changed ? `${changed} linha(s) alterada(s).` : "Nenhuma diferença textual."}</p><div class="version-diff-lines">${diffHtml(lines)}</div>`;
  }

  async #restoreVersion(version: DocumentVersionRow): Promise<void> {
    if (!this.#current || !this.#repository) return;
    if (!window.confirm(`Restaurar a versão ${version.numero}? O resultado será salvo como uma nova versão de restauração.`)) return;
    try {
      if (!(await this.#flushBeforeNavigation())) return;
      const restored = await this.#repository.restore(
        this.#current.id,
        version.numero,
        this.#current.lock_version,
        `Restauração da versão ${version.numero}`
      );
      this.#current = restored;
      this.#upsertSummary(restored);
      await this.#setEditorContent(restored.conteudo);
      this.#renderCurrentDocument();
      this.#renderDocumentList();
      this.#versions = await this.#repository.listVersions(restored.id);
      this.#selectedVersion = null;
      this.#renderVersionList();
      if (this.#versions[0]) await this.#previewVersion(this.#versions[0]);
      this.#toast(`Versão ${version.numero} restaurada como versão ${restored.versao_atual}.`);
    } catch (error) {
      byId<HTMLElement>("document-history-feedback").textContent = this.#errorMessage(error);
    }
  }

  async #exportLatestVersion(): Promise<void> {
    if (!this.#current || !this.#repository) return;
    const popup = window.open("", "_blank");
    if (!popup) {
      this.#toast("O navegador bloqueou a janela de exportação. Permita pop-ups e tente novamente.");
      return;
    }
    try {
      const versions = await this.#repository.listVersions(this.#current.id);
      const latest = versions[0];
      if (!latest) throw new Error("Crie uma versão ou publique o documento antes de exportar o PDF.");
      await this.#exportVersion(latest, popup);
    } catch (error) {
      popup.close();
      this.#toast(this.#errorMessage(error));
    }
  }

  async #exportVersion(version: DocumentVersionRow, target?: Window): Promise<void> {
    const popup = target ?? window.open("", "_blank");
    if (!popup) {
      this.#toast("O navegador bloqueou a janela de exportação. Permita pop-ups e tente novamente.");
      return;
    }
    try {
      const bodyHtml = await this.#renderVersionHtml(version);
      const html = createPrintDocument({
        version,
        bodyHtml,
        stylesheetUrl: new URL("styles.css", location.href).href,
        localeDate: this.#safeDate(version.criado_em)
      });
      openPrintDocument(html, popup);
    } catch (error) {
      popup.close();
      this.#toast(this.#errorMessage(error));
    }
  }

  async #renderVersionHtml(version: DocumentVersionRow): Promise<string> {
    let content = version.conteudo;
    if (this.#attachments) {
      content = await hydrateDocumentImages(content, (path) => this.#attachments!.signedUrl(path));
    }
    const host = document.createElement("div");
    host.className = "document-editor";
    const renderer = new Editor({
      element: host,
      extensions: createEditorExtensions({ resolveAcronym: snapshotResolver(version.snapshot_acronimos) }),
      content,
      editable: false
    });
    const html = host.innerHTML;
    renderer.destroy();
    return html;
  }

  async #loadAcronymCatalog(): Promise<void> {
    if (!this.#acronyms || !this.#session) return;
    try {
      this.#acronymCatalog = await this.#acronyms.listActive();
      this.#acronymCache.put(this.#acronymCatalog);
      this.#populateAcronymFilterOptions();
      this.#renderAcronymSelector();
      this.#renderFormulaAcronymSelector();
      window.dispatchEvent(new Event(ACRONYM_CACHE_UPDATED_EVENT));
    } catch (error) {
      this.#toast(`Catálogo de acrônimos: ${this.#errorMessage(error)}`);
    }
  }

  #startAcronymRealtime(): void {
    if (!this.#client || !(this.#acronyms instanceof SupabaseAcronymRepository) || this.#acronymChannel) return;
    this.#acronymChannel = this.#acronyms.subscribe((id) => void this.#refreshAcronym(id));
  }

  async #refreshAcronym(id: string): Promise<void> {
    if (!this.#acronyms) return;
    this.#acronymCache.invalidate(id);
    try {
      const records = await this.#acronyms.resolve([id]);
      this.#acronymCache.put(records);
      this.#acronymCache.markMissing([id], records.map((record) => record.id));
      await this.#loadAcronymCatalog();
    } finally {
      window.dispatchEvent(new Event(ACRONYM_CACHE_UPDATED_EVENT));
    }
  }

  async #resolveDocumentAcronyms(content: JSONContent): Promise<void> {
    if (!this.#acronyms) return;
    const ids = collectAcronymReferences(content).map((item) => item.acronymId);
    if (!ids.length) return;
    try {
      const records = await this.#acronyms.resolve(ids);
      this.#acronymCache.put(records);
      this.#acronymCache.markMissing(ids, records.map((record) => record.id));
      window.dispatchEvent(new Event(ACRONYM_CACHE_UPDATED_EVENT));
    } catch (error) {
      this.#toast(`Não foi possível resolver os acrônimos do documento: ${this.#errorMessage(error)}`);
    }
  }

  #populateAcronymFilterOptions(): void {
    const sources: Record<string, string[]> = {
      type: acronymFilterValues(this.#acronymCatalog, (record) => record.tipo),
      category: acronymFilterValues(this.#acronymCatalog, (record) => record.categoria),
      subject: acronymFilterValues(this.#acronymCatalog, (record) => record.assunto),
      unit: acronymFilterValues(this.#acronymCatalog, (record) => record.unidade),
      dimension: acronymFilterValues(this.#acronymCatalog, (record) => record.dimensoes ?? [])
    };
    for (const [key, values] of Object.entries(sources)) {
      const select = document.querySelector<HTMLSelectElement>(`select[data-acronym-filter="${key}"]`);
      if (!select) continue;
      const current = select.value;
      [...select.options].slice(1).forEach((option) => option.remove());
      for (const value of values) select.add(new Option(value, value));
      select.value = values.includes(current) ? current : "";
    }
  }

  #openAcronymSelector(): void {
    if (!this.#current || this.#readMode) return;
    this.#renderAcronymSelector();
    const dialog = byId<HTMLDialogElement>("acronym-selector-dialog");
    if (!dialog.open) dialog.showModal();
    queueMicrotask(() => byId<HTMLInputElement>("acronym-selector-search").focus());
  }

  #resetAcronymSelector(): void {
    this.#acronymFilters = { ...EMPTY_ACRONYM_FILTERS };
    byId<HTMLInputElement>("acronym-selector-search").value = "";
    document.querySelectorAll<HTMLSelectElement>("select[data-acronym-filter]").forEach((select) => { select.value = ""; });
    this.#renderAcronymSelector();
  }

  #renderAcronymSelector(): void {
    const query = document.getElementById("acronym-selector-search") as HTMLInputElement | null;
    if (!query) return;
    this.#acronymResults = filterAcronyms(this.#acronymCatalog, query.value, this.#acronymFilters);
    this.#acronymResultIndex = Math.min(Math.max(this.#acronymResultIndex, 0), Math.max(0, this.#acronymResults.length - 1));
    byId<HTMLElement>("acronym-selector-count").textContent = `${this.#acronymResults.length} resultado(s)`;
    const results = byId<HTMLElement>("acronym-selector-results");
    results.replaceChildren();
    for (const [index, record] of this.#acronymResults.entries()) {
      const button = documentNode("button", `acronym-selector-result${index === this.#acronymResultIndex ? " active" : ""}`) as HTMLButtonElement;
      button.type = "button";
      button.dataset.acronymResult = record.id;
      button.id = `acronym-selector-option-${index}`;
      button.setAttribute("role", "option");
      button.setAttribute("aria-selected", String(index === this.#acronymResultIndex));
      const symbol = documentNode("strong");
      symbol.textContent = record.acronimo;
      const name = documentNode("span");
      name.textContent = record.nome_extenso || record.descricao || "Sem descrição";
      const meta = documentNode("small");
      meta.textContent = [record.tipo, record.unidade, (record.dimensoes ?? []).join(", ")].filter(Boolean).join(" · ");
      button.append(symbol, name, meta);
      results.append(button);
    }
    if (!this.#acronymResults.length) {
      const empty = documentNode("p", "acronym-selector-empty");
      empty.textContent = "Nenhum acrônimo corresponde à busca e aos filtros.";
      results.append(empty);
    }
    query.setAttribute("aria-activedescendant", this.#acronymResults.length ? `acronym-selector-option-${this.#acronymResultIndex}` : "");
    this.#renderAcronymPreview();
  }

  #renderAcronymPreview(): void {
    const record = this.#acronymResults[this.#acronymResultIndex];
    byId<HTMLButtonElement>("insert-selected-acronym").disabled = !record;
    byId<HTMLElement>("acronym-preview-symbol").textContent = record?.acronimo ?? "Selecione um acrônimo";
    byId<HTMLElement>("acronym-preview-name").textContent = record?.nome_extenso || "";
    byId<HTMLElement>("acronym-preview-description").textContent = record?.descricao || "Sem descrição cadastrada.";
    byId<HTMLElement>("acronym-preview-indices").textContent = record?.dimensoes?.length
      ? `Índices: ${record.dimensoes.join(", ")}`
      : "Sem índices";
  }

  #handleAcronymSelectorKey(event: KeyboardEvent): void {
    if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Home" || event.key === "End") {
      event.preventDefault();
      const last = Math.max(0, this.#acronymResults.length - 1);
      if (event.key === "Home") this.#acronymResultIndex = 0;
      else if (event.key === "End") this.#acronymResultIndex = last;
      else {
        const delta = event.key === "ArrowDown" ? 1 : -1;
        this.#acronymResultIndex = Math.min(last, Math.max(0, this.#acronymResultIndex + delta));
      }
      this.#renderAcronymSelector();
      byId<HTMLElement>("acronym-selector-results").querySelector(".active")?.scrollIntoView({ block: "nearest" });
    } else if (event.key === "Enter") {
      event.preventDefault();
      this.#insertSelectedAcronym();
    }
  }

  #insertSelectedAcronym(): void {
    const record = this.#acronymResults[this.#acronymResultIndex];
    if (!record) return;
    const chain = this.#editor.chain().focus();
    if (this.#acronymTriggerRange) chain.deleteRange(this.#acronymTriggerRange);
    chain.insertContent({
      type: "acronymRef",
      attrs: {
        acronymId: record.id,
        occurrenceId: crypto.randomUUID(),
        indices: [...(record.dimensoes ?? [])],
        display: "symbol"
      }
    }).insertContent(" ").run();
    this.#acronymTriggerRange = null;
    this.#toast(`${record.acronimo} inserido. Você pode inserir outro ou fechar a janela.`);
    queueMicrotask(() => byId<HTMLInputElement>("acronym-selector-search").focus());
  }

  async #openAcronymDetails(id: string): Promise<void> {
    let record = this.#acronymCache.get(id);
    if (record === undefined && this.#acronyms) {
      const resolved = await this.#acronyms.resolve([id]);
      this.#acronymCache.put(resolved);
      this.#acronymCache.markMissing([id], resolved.map((item) => item.id));
      record = this.#acronymCache.get(id);
    }
    byId<HTMLElement>("acronym-details-title").textContent = record?.acronimo ?? "Referência ausente";
    byId<HTMLElement>("acronym-details-status").textContent = record
      ? (record.active ? "Ativo no catálogo" : "Inativo no catálogo; mantido para documentos existentes")
      : "O registro não foi encontrado no catálogo.";
    byId<HTMLElement>("acronym-details-name").textContent = record?.nome_extenso || "";
    byId<HTMLElement>("acronym-details-description").textContent = record?.descricao || "Sem descrição cadastrada.";
    const link = byId<HTMLAnchorElement>("acronym-details-catalog-link");
    link.hidden = !record;
    if (record) link.href = `?view=catalog#${encodeURIComponent(record.acronimo)}`;
    const usage = byId<HTMLElement>("acronym-details-usage");
    usage.replaceChildren();
    if (this.#acronyms && record) {
      try {
        const documents = await this.#acronyms.documentsUsing(record.id);
        const summary = documentNode("p");
        summary.textContent = `Usado em ${documents.length} caderno(s).`;
        usage.append(summary);
        for (const item of documents) {
          if (!item.documento) continue;
          const anchor = documentNode("a");
          anchor.href = `?view=documents&documento=${encodeURIComponent(item.documento_id)}`;
          anchor.textContent = `${item.documento.titulo} (${item.quantidade_ocorrencias} ocorrência(s))`;
          usage.append(anchor);
        }
      } catch {
        const warning = documentNode("p");
        warning.textContent = "Não foi possível consultar os cadernos relacionados.";
        usage.append(warning);
      }
    }
    byId<HTMLDialogElement>("acronym-details-dialog").showModal();
  }

  #openFormulaFromDocument(formulaId: string): void {
    let match: { position: number; type: "formulaInline" | "formulaBlock"; attrs: FormulaAttributes } | null = null;
    this.#editor.state.doc.descendants((node, position) => {
      if (match || (node.type.name !== "formulaInline" && node.type.name !== "formulaBlock")) return;
      if (String(node.attrs.formulaId || "") !== formulaId) return;
      match = {
        position,
        type: node.type.name,
        attrs: node.attrs as FormulaAttributes
      };
    });
    if (match) this.#openFormulaEditor(match);
  }

  #openFormulaEditor(existing: { position: number; type: "formulaInline" | "formulaBlock"; attrs: FormulaAttributes } | null = null): void {
    if (!this.#current || this.#readMode) return;
    this.#formulaEditPosition = existing?.position ?? null;
    this.#formulaEditType = existing?.type ?? "formulaBlock";
    this.#formulaRefs = Object.fromEntries(
      Object.entries(existing?.attrs.refs ?? {}).map(([alias, reference]) => [alias, {
        acronymId: reference.acronymId,
        indices: [...reference.indices]
      }])
    );
    this.#formulaWhereOrder = [...(existing?.attrs.whereOrder ?? Object.keys(this.#formulaRefs))];
    this.#formulaHiddenRefs = [...(existing?.attrs.hiddenRefs ?? [])];
    this.#formulaSourceAcronymId = existing?.attrs.sourceAcronymId ?? null;
    const display = byId<HTMLSelectElement>("formula-display");
    display.value = this.#formulaEditType === "formulaInline" ? "inline" : "block";
    display.disabled = Boolean(existing);
    byId<HTMLElement>("formula-editor-title").textContent = existing ? "Editar fórmula" : "Inserir fórmula";
    byId<HTMLElement>("formula-editor-feedback").textContent = "";
    const source = this.#formulaSourceAcronymId ? this.#acronymCache.get(this.#formulaSourceAcronymId) : null;
    byId<HTMLInputElement>("formula-acronym-search").value = source?.acronimo ?? "";
    this.#setFormulaText(source ? catalogPrimaryLatex(source) : existing?.attrs.template ?? "");
    this.#renderFormulaAcronymSelector();
    this.#renderFormulaReferences();
    this.#renderFormulaSourceState();
    this.#renderFormulaPreview();
    const dialog = byId<HTMLDialogElement>("formula-editor-dialog");
    if (!dialog.open) dialog.showModal();
    queueMicrotask(() => this.#formulaEditor.focus());
  }

  #setFormulaText(value: string): void {
    this.#suppressFormulaTextChange = true;
    try {
      this.#formulaEditor.dispatch({
        changes: { from: 0, to: this.#formulaEditor.state.doc.length, insert: value },
        selection: { anchor: value.length }
      });
    } finally {
      this.#suppressFormulaTextChange = false;
    }
  }

  #insertFormulaText(value: string): void {
    const selection = this.#formulaEditor.state.selection.main;
    this.#formulaEditor.dispatch({
      changes: { from: selection.from, to: selection.to, insert: value },
      selection: { anchor: selection.from + value.length }
    });
    this.#formulaEditor.focus();
  }

  #renderFormulaAcronymSelector(): void {
    const search = document.getElementById("formula-acronym-search") as HTMLInputElement | null;
    const select = document.getElementById("formula-acronym-results") as HTMLSelectElement | null;
    if (!search || !select) return;
    const selected = select.value;
    this.#formulaAcronymResults = filterAcronyms(this.#acronymCatalog, search.value, { ...EMPTY_ACRONYM_FILTERS }).slice(0, 120);
    select.replaceChildren();
    for (const record of this.#formulaAcronymResults) {
      const option = new Option(`${record.acronimo} — ${record.nome_extenso || record.descricao || "Sem descrição"}`, record.id);
      select.add(option);
    }
    if (this.#formulaAcronymResults.some((record) => record.id === selected)) select.value = selected;
    else if (select.options.length) select.selectedIndex = 0;
    this.#selectFormulaAcronym();
  }

  #selectFormulaAcronym(): void {
    const selectedId = byId<HTMLSelectElement>("formula-acronym-results").value;
    const record = this.#formulaAcronymResults.find((item) => item.id === selectedId);
    const aliasInput = byId<HTMLInputElement>("formula-reference-alias");
    const indicesInput = byId<HTMLInputElement>("formula-reference-indices");
    if (!record) {
      aliasInput.value = "";
      indicesInput.value = "";
      this.#renderSelectedFullCalculationOption(null);
      return;
    }
    aliasInput.value = this.#uniqueFormulaAlias(slugFormulaAlias(record.acronimo));
    indicesInput.value = (record.dimensoes ?? []).join(", ");
    this.#renderSelectedFullCalculationOption(record);
  }

  #renderSelectedFullCalculationOption(record: AcronymRecord | null): void {
    const number = byId<HTMLElement>("formula-selected-command-number");
    const title = byId<HTMLElement>("formula-selected-command-title");
    const text = byId<HTMLElement>("formula-selected-command-text");
    const help = byId<HTMLElement>("formula-full-calculation-help");
    const button = byId<HTMLButtonElement>("use-full-acronym-calculation");
    const hasFormula = Boolean(record && catalogPrimaryLatex(record));
    const editingInline = this.#formulaEditPosition !== null && this.#formulaEditType === "formulaInline";
    number.textContent = record?.numero_linha_comando === null || record?.numero_linha_comando === undefined
      ? "s/n"
      : String(record.numero_linha_comando);
    title.textContent = record ? `${record.acronimo} — ${record.nome_extenso || record.descricao || "Sem descrição"}` : "Selecione um acrônimo";
    text.textContent = record?.texto_linha_comando || "Escolha um item para consultar o cálculo disponível.";
    button.disabled = !hasFormula || editingInline;
    help.textContent = editingInline
      ? "O cálculo completo é um bloco. Insira uma nova fórmula em bloco para usar esta opção."
      : hasFormula
        ? "Inclui a linha de comando, o cálculo e o bloco “Onde:”."
        : "Este acrônimo não possui um cálculo completo cadastrado.";
  }

  #useFullAcronymCalculation(): void {
    const selectedId = byId<HTMLSelectElement>("formula-acronym-results").value;
    const record = this.#formulaAcronymResults.find((item) => item.id === selectedId);
    const feedback = byId<HTMLElement>("formula-editor-feedback");
    if (!record || !catalogPrimaryLatex(record)) {
      feedback.textContent = "Selecione um acrônimo que possua cálculo completo cadastrado.";
      return;
    }
    if (this.#formulaEditPosition !== null && this.#formulaEditType === "formulaInline") {
      feedback.textContent = "Um cálculo completo só pode ser inserido como bloco. Crie uma nova fórmula em bloco.";
      return;
    }
    this.#formulaSourceAcronymId = record.id;
    this.#formulaRefs = {};
    this.#formulaWhereOrder = [];
    this.#formulaHiddenRefs = [];
    const records = [record];
    const unresolved: string[] = [];
    for (const symbol of catalogDependencySymbols(record)) {
      const dependency = this.#acronymCatalog.find((item) => item.id === symbol
        || item.acronimo.toLocaleUpperCase("pt-BR") === symbol.toLocaleUpperCase("pt-BR"));
      if (dependency && !records.some((item) => item.id === dependency.id)) records.push(dependency);
      else if (!dependency) unresolved.push(symbol);
    }
    for (const item of records) {
      const alias = this.#uniqueFormulaAlias(slugFormulaAlias(item.acronimo));
      this.#formulaRefs[alias] = {
        acronymId: item.id,
        indices: (item.dimensoes ?? []).map(String).filter(Boolean)
      };
      this.#formulaWhereOrder.push(alias);
    }
    byId<HTMLSelectElement>("formula-display").value = "block";
    this.#setFormulaText(catalogPrimaryLatex(record));
    feedback.textContent = unresolved.length
      ? `Cálculo vinculado. Dependência(s) não localizada(s) no catálogo: ${unresolved.join(", ")}.`
      : "";
    this.#renderFormulaSourceState();
    this.#renderFormulaReferences();
    this.#renderFormulaPreview();
  }

  #clearFormulaSource(): void {
    this.#formulaSourceAcronymId = null;
    byId<HTMLElement>("formula-editor-feedback").textContent = "A expressão agora é personalizada; o texto e o cálculo não serão mais atualizados pelo acrônimo de origem.";
    this.#renderFormulaSourceState();
    this.#renderFormulaReferences();
    this.#renderFormulaPreview();
    this.#formulaEditor.focus();
  }

  #renderFormulaSourceState(): void {
    const state = byId<HTMLElement>("formula-source-state");
    const source = this.#formulaSourceAcronymId ? this.#acronymCache.get(this.#formulaSourceAcronymId) : null;
    state.hidden = !this.#formulaSourceAcronymId;
    byId<HTMLElement>("formula-source-name").textContent = source
      ? `${source.acronimo} · linha ${source.numero_linha_comando ?? "s/n"}`
      : "Acrônimo de origem indisponível";
  }

  #uniqueFormulaAlias(base: string): string {
    if (!this.#formulaRefs[base]) return base;
    let suffix = 2;
    while (this.#formulaRefs[`${base}_${suffix}`]) suffix += 1;
    return `${base}_${suffix}`;
  }

  #addFormulaReference(): void {
    const selectedId = byId<HTMLSelectElement>("formula-acronym-results").value;
    const record = this.#formulaAcronymResults.find((item) => item.id === selectedId);
    const alias = byId<HTMLInputElement>("formula-reference-alias").value.trim();
    const feedback = byId<HTMLElement>("formula-editor-feedback");
    if (!record) {
      feedback.textContent = "Selecione um acrônimo.";
      return;
    }
    if (!/^[A-Za-z][A-Za-z0-9_-]*$/u.test(alias)) {
      feedback.textContent = "O apelido deve começar por letra e usar apenas letras, números, hífen ou sublinhado.";
      return;
    }
    if (this.#formulaRefs[alias] && this.#formulaRefs[alias]?.acronymId !== record.id) {
      feedback.textContent = `O apelido “${alias}” já pertence a outra variável.`;
      return;
    }
    const indices = byId<HTMLInputElement>("formula-reference-indices").value
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean);
    this.#formulaRefs[alias] = { acronymId: record.id, indices };
    if (!this.#formulaWhereOrder.includes(alias)) this.#formulaWhereOrder.push(alias);
    this.#formulaHiddenRefs = this.#formulaHiddenRefs.filter((item) => item !== alias);
    this.#insertFormulaText(`{{${alias}}}`);
    feedback.textContent = "";
    this.#renderFormulaReferences();
    this.#renderFormulaPreview();
    this.#selectFormulaAcronym();
  }

  #handleFormulaReferenceAction(event: Event): void {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>("button[data-formula-ref-action]");
    const alias = button?.dataset.formulaAlias;
    const action = button?.dataset.formulaRefAction;
    if (!alias || !action || !this.#formulaRefs[alias]) return;
    if (action === "up" || action === "down") {
      const order = [...this.#formulaWhereOrder];
      const current = order.indexOf(alias);
      const target = current + (action === "up" ? -1 : 1);
      if (current >= 0 && target >= 0 && target < order.length) {
        [order[current], order[target]] = [order[target]!, order[current]!];
        this.#formulaWhereOrder = order;
      }
    } else if (action === "hide") {
      this.#formulaHiddenRefs = this.#formulaHiddenRefs.includes(alias)
        ? this.#formulaHiddenRefs.filter((item) => item !== alias)
        : [...this.#formulaHiddenRefs, alias];
    } else if (action === "remove" && !formulaAliases(this.#formulaEditor.state.doc.toString()).includes(alias)) {
      delete this.#formulaRefs[alias];
      this.#formulaWhereOrder = this.#formulaWhereOrder.filter((item) => item !== alias);
      this.#formulaHiddenRefs = this.#formulaHiddenRefs.filter((item) => item !== alias);
    }
    this.#renderFormulaReferences();
    this.#renderFormulaPreview();
  }

  #renderFormulaReferences(): void {
    const list = document.getElementById("formula-reference-list");
    if (!list) return;
    list.replaceChildren();
    const aliasesInFormula = new Set(formulaAliases(this.#formulaEditor.state.doc.toString()));
    const sourceMode = Boolean(this.#formulaSourceAcronymId);
    const aliases = [...new Set([...this.#formulaWhereOrder, ...Object.keys(this.#formulaRefs)])]
      .filter((alias) => Boolean(this.#formulaRefs[alias]));
    if (!aliases.length) {
      const empty = documentNode("p", "formula-reference-empty");
      empty.textContent = "Insira acrônimos para gerar o bloco “Onde:”.";
      list.append(empty);
      return;
    }
    aliases.forEach((alias, index) => {
      const reference = this.#formulaRefs[alias]!;
      const record = this.#acronymCache.get(reference.acronymId);
      const row = documentNode("article", `formula-reference-row${this.#formulaHiddenRefs.includes(alias) ? " is-hidden" : ""}`);
      const copy = documentNode("div", "formula-reference-copy");
      const key = documentNode("strong");
      const aliasCode = documentNode("code");
      aliasCode.textContent = `{{${alias}}}`;
      key.append(aliasCode);
      const symbol = documentNode("span");
      symbol.textContent = `${record?.acronimo ?? "Referência ausente"}${reference.indices.length ? ` (${reference.indices.join(", ")})` : ""}`;
      const detail = documentNode("small");
      const used = sourceMode || aliasesInFormula.has(alias);
      detail.textContent = used
        ? (this.#formulaHiddenRefs.includes(alias) ? "Removido do bloco “Onde:”" : sourceMode ? "Incluído no cálculo completo sincronizado" : "Descrição sincronizada com a base")
        : "Variável não usada na expressão";
      copy.append(key, symbol, detail);
      const actions = documentNode("div", "formula-reference-actions");
      actions.append(
        this.#formulaReferenceButton("↑", "up", alias, "Mover item para cima", index === 0),
        this.#formulaReferenceButton("↓", "down", alias, "Mover item para baixo", index === aliases.length - 1),
        this.#formulaReferenceButton(this.#formulaHiddenRefs.includes(alias) ? "↩" : "−", "hide", alias, this.#formulaHiddenRefs.includes(alias) ? "Recolocar no bloco Onde" : "Remover do bloco Onde", !used)
      );
      if (!used) actions.append(this.#formulaReferenceButton("×", "remove", alias, "Excluir variável não usada"));
      row.append(copy, actions);
      list.append(row);
    });
  }

  #formulaReferenceButton(label: string, action: string, alias: string, title: string, disabled = false): HTMLButtonElement {
    const button = documentNode("button") as HTMLButtonElement;
    button.type = "button";
    button.textContent = label;
    button.title = title;
    button.setAttribute("aria-label", title);
    button.dataset.formulaRefAction = action;
    button.dataset.formulaAlias = alias;
    button.disabled = disabled;
    return button;
  }

  #currentFormulaAttributes(): FormulaAttributes {
    return {
      schemaVersion: FORMULA_SCHEMA_VERSION,
      formulaId: this.#formulaEditPosition === null
        ? crypto.randomUUID()
        : String(this.#editor.state.doc.nodeAt(this.#formulaEditPosition)?.attrs.formulaId || crypto.randomUUID()),
      template: this.#formulaEditor.state.doc.toString(),
      refs: Object.fromEntries(Object.entries(this.#formulaRefs).map(([alias, reference]) => [alias, {
        acronymId: reference.acronymId,
        indices: [...reference.indices]
      }])),
      whereOrder: [...this.#formulaWhereOrder],
      hiddenRefs: [...this.#formulaHiddenRefs],
      sourceAcronymId: this.#formulaSourceAcronymId
    };
  }

  #renderFormulaPreview(): void {
    const preview = document.getElementById("formula-preview");
    const status = document.getElementById("formula-preview-status");
    if (!preview || !status) return;
    preview.replaceChildren();
    preview.classList.remove("formula-preview-error", "is-catalog-calculation", "catalog-calculation");
    const attributes = this.#currentFormulaAttributes();
    if (attributes.sourceAcronymId) {
      const source = this.#acronymCache.get(attributes.sourceAcronymId);
      if (!source) {
        preview.classList.add("formula-preview-error");
        preview.textContent = "O acrônimo vinculado ao cálculo completo não está disponível no catálogo.";
        status.textContent = "Referência ausente";
        return;
      }
      preview.classList.add("is-catalog-calculation");
      renderCatalogCalculation(preview, source);
      status.textContent = `Cálculo completo sincronizado · linha ${source.numero_linha_comando ?? "s/n"}`;
      return;
    }
    const rendered = renderFormulaTemplate(attributes, (id) => this.#acronymCache.get(id));
    const issues = [
      rendered.missingAliases.length ? `Sem vínculo: ${rendered.missingAliases.join(", ")}` : "",
      rendered.unresolvedAcronymIds.length ? `Ausentes: ${rendered.unresolvedAcronymIds.join(", ")}` : ""
    ].filter(Boolean);
    try {
      renderKatex(preview, rendered.latex || "\\text{Digite uma expressão}", byId<HTMLSelectElement>("formula-display").value === "block");
      status.textContent = issues.join(" · ") || "Prévia atualizada";
    } catch (error) {
      preview.classList.add("formula-preview-error");
      preview.textContent = error instanceof Error ? error.message : "Não foi possível renderizar a expressão.";
      status.textContent = "LaTeX inválido";
    }
  }

  #submitFormula(event: SubmitEvent): void {
    event.preventDefault();
    const attributes = this.#currentFormulaAttributes();
    const errors = validateFormula(attributes, (id) => this.#acronymCache.get(id));
    const feedback = byId<HTMLElement>("formula-editor-feedback");
    if (errors.length) {
      feedback.textContent = errors.join(" ");
      return;
    }
    const requestedType = byId<HTMLSelectElement>("formula-display").value === "inline" ? "formulaInline" : "formulaBlock";
    if (this.#formulaEditPosition !== null) {
      const node = this.#editor.state.doc.nodeAt(this.#formulaEditPosition);
      if (!node || node.type.name !== this.#formulaEditType) {
        feedback.textContent = "A fórmula mudou enquanto a janela estava aberta. Feche e tente novamente.";
        return;
      }
      this.#editor.view.dispatch(this.#editor.state.tr.setNodeMarkup(this.#formulaEditPosition, undefined, attributes));
      this.#editor.chain().focus().setNodeSelection(this.#formulaEditPosition).run();
    } else {
      const chain = this.#editor.chain().focus().insertContent({ type: requestedType, attrs: attributes });
      if (requestedType === "formulaInline") chain.insertContent(" ");
      chain.run();
    }
    byId<HTMLDialogElement>("formula-editor-dialog").close();
    this.#toast("Fórmula aplicada e vinculada ao catálogo.");
  }

  #setBlockAttributes(attributes: Record<string, unknown>): void {
    const type = this.#editor.isActive("heading") ? "heading" : "paragraph";
    this.#editor.chain().focus().updateAttributes(type, attributes).run();
  }

  #changeIndent(delta: number): void {
    if (this.#editor.isActive("listItem")) {
      if (delta > 0) this.#editor.chain().focus().sinkListItem("listItem").run();
      else this.#editor.chain().focus().liftListItem("listItem").run();
      return;
    }
    const type = this.#editor.isActive("heading") ? "heading" : "paragraph";
    const current = Number(this.#editor.getAttributes(type).indent) || 0;
    this.#setBlockAttributes({ indent: Math.min(8, Math.max(0, current + delta)) });
  }

  async #uploadImages(files: File[]): Promise<void> {
    if (!this.#attachments || !this.#current || !this.#session) {
      this.#toast("Selecione um documento e entre com uma conta autorizada.");
      return;
    }
    const status = byId<HTMLElement>("document-upload-state");
    status.hidden = false;
    status.textContent = `Enviando ${files.length} imagem(ns)…`;
    try {
      for (const file of files) {
        const attachment = await this.#attachments.upload(this.#current.id, this.#session.user.id, file);
        const src = await this.#attachments.signedUrl(attachment.caminho);
        this.#editor.chain().focus().insertContent({
          type: "image",
          attrs: {
            src,
            storagePath: attachment.caminho,
            alt: attachment.texto_alternativo || file.name,
            title: file.name,
            caption: null,
            align: "center"
          }
        }).run();
      }
      status.textContent = "Imagem salva no Storage.";
      window.setTimeout(() => { status.hidden = true; }, 2200);
    } catch (error) {
      status.textContent = this.#errorMessage(error);
      this.#toast(this.#errorMessage(error));
    }
  }

  #handleImagePaste(event: ClipboardEvent): void {
    const files = Array.from(event.clipboardData?.files ?? []).filter((file) => file.type.startsWith("image/"));
    if (!files.length) return;
    event.preventDefault();
    void this.#uploadImages(files);
  }

  #handleImageDrop(event: DragEvent): void {
    const files = Array.from(event.dataTransfer?.files ?? []).filter((file) => file.type.startsWith("image/"));
    if (!files.length) return;
    event.preventDefault();
    void this.#uploadImages(files);
  }

  #editImageCaption(): void {
    if (!this.#editor.isActive("image")) return;
    const current = String(this.#editor.getAttributes("image").caption || "");
    const caption = window.prompt("Legenda da imagem (deixe vazio para remover):", current);
    if (caption === null) return;
    this.#editor.chain().focus().updateAttributes("image", { caption: caption.trim() || null }).run();
  }

  #editImageAlt(): void {
    if (!this.#editor.isActive("image")) return;
    const current = String(this.#editor.getAttributes("image").alt || "");
    const alt = window.prompt("Texto alternativo para acessibilidade:", current);
    if (alt === null) return;
    this.#editor.chain().focus().updateAttributes("image", { alt: alt.trim() }).run();
  }

  #openLinkDialog(): void {
    const current = String(this.#editor.getAttributes("link").href || "");
    byId<HTMLInputElement>("document-link-url").value = current.startsWith("?") ? "" : current;
    byId<HTMLInputElement>("document-link-anchor").value = "";
    const select = byId<HTMLSelectElement>("document-link-document");
    select.replaceChildren(new Option("Documento atual ou URL externa", ""));
    for (const item of this.#documents) select.add(new Option(item.titulo, item.id));
    byId<HTMLElement>("document-link-feedback").textContent = "";
    byId<HTMLDialogElement>("document-link-dialog").showModal();
    queueMicrotask(() => byId<HTMLInputElement>("document-link-url").focus());
  }

  #submitLink(event: SubmitEvent): void {
    event.preventDefault();
    const external = byId<HTMLInputElement>("document-link-url").value.trim();
    const documentId = byId<HTMLSelectElement>("document-link-document").value;
    const anchor = normalizeAnchor(byId<HTMLInputElement>("document-link-anchor").value);
    const candidate = documentId
      ? `?view=documents&documento=${encodeURIComponent(documentId)}${anchor ? `#${anchor}` : ""}`
      : external;
    const href = sanitizeLinkHref(candidate);
    if (!href) {
      byId<HTMLElement>("document-link-feedback").textContent = "Use uma URL http(s), e-mail, telefone ou selecione um documento.";
      return;
    }
    const chain = this.#editor.chain().focus();
    if (this.#editor.state.selection.empty) {
      chain.insertContent({ type: "text", text: href, marks: [{ type: "link", attrs: { href } }] }).run();
    } else {
      chain.extendMarkRange("link").setLink({ href }).run();
    }
    byId<HTMLDialogElement>("document-link-dialog").close();
  }

  #setAnchor(): void {
    const parent = this.#editor.state.selection.$from.parent;
    const suggested = normalizeAnchor(parent.textContent) || "secao";
    const value = window.prompt("Identificador da âncora (sem espaços):", suggested);
    if (value === null) return;
    const anchorId = normalizeAnchor(value);
    if (!anchorId) {
      this.#toast("Informe um nome válido para a âncora.");
      return;
    }
    this.#setBlockAttributes({ anchorId });
    this.#toast(`Âncora #${anchorId} criada.`);
  }

  #openFindDialog(): void {
    this.#findCursor = this.#editor.state.selection.to;
    byId<HTMLElement>("document-find-feedback").textContent = "";
    byId<HTMLDialogElement>("document-find-dialog").showModal();
    queueMicrotask(() => byId<HTMLInputElement>("document-find-text").focus());
  }

  #textMatches(): Array<{ from: number; to: number }> {
    const query = byId<HTMLInputElement>("document-find-text").value;
    const matchCase = byId<HTMLInputElement>("document-find-case").checked;
    const matches: Array<{ from: number; to: number }> = [];
    if (!query) return matches;
    this.#editor.state.doc.descendants((node, position) => {
      if (!node.isText || !node.text) return;
      for (const offset of findTextOffsets(node.text, query, matchCase)) {
        matches.push({ from: position + offset, to: position + offset + query.length });
      }
    });
    return matches;
  }

  #findNext(): void {
    const matches = this.#textMatches();
    const feedback = byId<HTMLElement>("document-find-feedback");
    if (!matches.length) {
      feedback.textContent = "Nenhuma ocorrência encontrada.";
      return;
    }
    const next = matches.find((match) => match.from >= this.#findCursor) ?? matches[0]!;
    this.#findCursor = next.to;
    this.#editor.chain().focus().setTextSelection(next).scrollIntoView().run();
    feedback.textContent = `${matches.length} ocorrência(s).`;
  }

  #replaceOne(): void {
    const query = byId<HTMLInputElement>("document-find-text").value;
    const replacement = byId<HTMLInputElement>("document-replace-text").value;
    const { from, to } = this.#editor.state.selection;
    const selected = this.#editor.state.doc.textBetween(from, to, " ");
    const matchCase = byId<HTMLInputElement>("document-find-case").checked;
    const equals = matchCase ? selected === query : selected.toLocaleLowerCase("pt-BR") === query.toLocaleLowerCase("pt-BR");
    if (!query || !equals) {
      this.#findNext();
      return;
    }
    this.#editor.chain().focus().insertContentAt({ from, to }, replacement).run();
    this.#findCursor = from + replacement.length;
    this.#findNext();
  }

  #replaceAll(): void {
    const replacement = byId<HTMLInputElement>("document-replace-text").value;
    const matches = this.#textMatches();
    if (!matches.length) {
      byId<HTMLElement>("document-find-feedback").textContent = "Nenhuma ocorrência encontrada.";
      return;
    }
    const transaction = this.#editor.state.tr;
    for (const match of matches.reverse()) transaction.insertText(replacement, match.from, match.to);
    this.#editor.view.dispatch(transaction);
    byId<HTMLElement>("document-find-feedback").textContent = `${matches.length} ocorrência(s) substituída(s).`;
  }

  #handleSlashCommand(event: Event): void {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>("button[data-slash-command]");
    if (!button?.dataset.slashCommand) return;
    const { $from } = this.#editor.state.selection;
    this.#editor.chain().focus().deleteRange({ from: $from.start(), to: $from.end() }).run();
    const command = button.dataset.slashCommand;
    const toolbarButton = document.querySelector<HTMLButtonElement>(`button[data-editor-command="${command}"]`);
    toolbarButton?.click();
    byId<HTMLElement>("document-slash-menu").hidden = true;
  }

  #handleTocClick(event: Event): void {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>("button[data-toc-position]");
    if (!button?.dataset.tocPosition) return;
    const position = Number(button.dataset.tocPosition);
    if (!Number.isFinite(position)) return;
    this.#editor.chain().setTextSelection(position).scrollIntoView().run();
  }

  async #toggleReadMode(): Promise<void> {
    if (!this.#readMode && !(await this.#flushBeforeNavigation())) return;
    this.#readMode = !this.#readMode;
    this.#editor.setEditable(Boolean(this.#session) && (this.#session?.user as (Session["user"] & { papel?: string }) | undefined)?.papel !== "leitor" && !this.#readMode);
    document.body.classList.toggle("document-read-mode", this.#readMode);
    byId<HTMLButtonElement>("document-read-mode").textContent = this.#readMode ? "Voltar a editar" : "Modo leitura";
    this.#renderEditorState();
  }

  #renderEditorState(): void {
    const content = canonicalizeDocument(this.#editor.getJSON());
    const stats = countText(content);
    const characterStorage = this.#editor.storage.characterCount as { characters?: () => number; words?: () => number } | undefined;
    const words = characterStorage?.words?.() ?? stats.words;
    const characters = characterStorage?.characters?.() ?? stats.characters;
    const statsElement = document.getElementById("document-text-stats");
    if (statsElement) statsElement.textContent = `${words} palavra(s) · ${characters} caractere(s)`;

    const activeCommands: Record<string, boolean> = {
      bold: this.#editor.isActive("bold"),
      italic: this.#editor.isActive("italic"),
      underline: this.#editor.isActive("underline"),
      strike: this.#editor.isActive("strike"),
      subscript: this.#editor.isActive("subscript"),
      superscript: this.#editor.isActive("superscript"),
      "align-left": this.#editor.isActive({ textAlign: "left" }),
      "align-center": this.#editor.isActive({ textAlign: "center" }),
      "align-right": this.#editor.isActive({ textAlign: "right" }),
      "align-justify": this.#editor.isActive({ textAlign: "justify" }),
      "bullet-list": this.#editor.isActive("bulletList"),
      "ordered-list": this.#editor.isActive("orderedList"),
      "task-list": this.#editor.isActive("taskList"),
      blockquote: this.#editor.isActive("blockquote"),
      link: this.#editor.isActive("link")
    };
    document.querySelectorAll<HTMLButtonElement>("button[data-editor-command]").forEach((button) => {
      button.classList.toggle("active", Boolean(activeCommands[button.dataset.editorCommand ?? ""]));
      button.setAttribute("aria-pressed", String(Boolean(activeCommands[button.dataset.editorCommand ?? ""])));
    });
    const tableTools = document.getElementById("document-table-tools");
    if (tableTools) tableTools.hidden = !this.#editor.isActive("table");
    const imageTools = document.getElementById("document-image-tools");
    if (imageTools) imageTools.hidden = !this.#editor.isActive("image");

    const blockStyle = document.getElementById("document-block-style") as HTMLSelectElement | null;
    if (blockStyle) {
      let value = "paragraph";
      for (let level = 1; level <= 6; level += 1) {
        if (this.#editor.isActive("heading", { level })) value = `heading-${level}`;
      }
      blockStyle.value = value;
    }
    this.#renderToc();
    this.#renderSlashMenu();
  }

  #renderToc(): void {
    const toc = document.getElementById("document-toc");
    if (!toc) return;
    toc.replaceChildren();
    this.#editor.state.doc.descendants((node, position) => {
      if (node.type.name !== "heading") return;
      const button = documentNode("button", "document-toc-item") as HTMLButtonElement;
      button.type = "button";
      button.dataset.tocPosition = String(position + 1);
      button.dataset.level = String(node.attrs.level || 1);
      button.textContent = node.textContent || "Título sem texto";
      toc.append(button);
    });
    if (!toc.childElementCount) {
      const empty = documentNode("span", "document-toc-empty");
      empty.textContent = "Adicione títulos para gerar o sumário.";
      toc.append(empty);
    }
  }

  #renderSlashMenu(): void {
    const menu = document.getElementById("document-slash-menu");
    if (!menu || this.#readMode || !this.#current) return;
    const parent = this.#editor.state.selection.$from.parent;
    const text = parent.type.name === "paragraph" ? parent.textContent : "";
    if (!text.startsWith("/")) {
      menu.hidden = true;
      return;
    }
    const query = normalize(text.slice(1));
    let visible = 0;
    menu.querySelectorAll<HTMLButtonElement>("button[data-slash-command]").forEach((button) => {
      const show = !query || normalize(button.dataset.slashLabel || button.textContent || "").includes(query);
      button.hidden = !show;
      if (show) visible += 1;
    });
    menu.hidden = visible === 0;
  }

  async #requestMagicLink(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (this.#mariaDbApi) {
      try {
        await this.#mariaDbApi.login(
          byId<HTMLInputElement>("documents-auth-email").value.trim(),
          byId<HTMLInputElement>("documents-auth-password").value
        );
        this.#session = mariaDbSession(this.#mariaDbApi);
        await this.#handleSessionChange();
      } catch (error) {
        this.#showAccessMessage(this.#errorMessage(error), false);
      }
      return;
    }
    if (!this.#client) return;
    const email = byId<HTMLInputElement>("documents-auth-email").value.trim();
    const redirect = new URL(location.href);
    redirect.searchParams.set("view", "documents");
    redirect.searchParams.delete("documento");
    const { error } = await this.#client.auth.signInWithOtp({
      email,
      options: { emailRedirectTo: redirect.toString() }
    });
    this.#showAccessMessage(error ? error.message : "Enviamos um link de acesso para o e-mail informado.", Boolean(this.#session));
  }

  async #signOut(): Promise<void> {
    if (!this.#client && !this.#mariaDbApi) return;
    if (!(await this.#flushBeforeNavigation())) {
      this.#toast("O logout foi cancelado para preservar alterações não salvas.");
      return;
    }
    if (this.#mariaDbApi) {
      await this.#mariaDbApi.logout();
      this.#session = null;
      await this.#handleSessionChange();
    } else await this.#client!.auth.signOut();
  }

  #showAccessMessage(message: string, allowSignOut: boolean): void {
    const auth = byId<HTMLElement>("documents-auth");
    auth.hidden = false;
    byId<HTMLElement>("documents-auth-message").textContent = message;
    byId<HTMLFormElement>("documents-auth-form").hidden = Boolean(this.#session);
    byId<HTMLButtonElement>("documents-sign-out").hidden = !allowSignOut;
    byId<HTMLElement>("document-empty-state").hidden = true;
    byId<HTMLElement>("document-editor-panel").hidden = true;
    byId<HTMLButtonElement>("new-document").disabled = true;
  }

  #hideAccessMessage(): void {
    byId<HTMLElement>("documents-auth").hidden = true;
    byId<HTMLButtonElement>("new-document").disabled = false;
    this.#renderCurrentDocument();
  }

  #upsertSummary(document: DocumentRow): void {
    const summary: DocumentSummary = {
      id: document.id,
      titulo: document.titulo,
      status: document.status,
      versao_atual: document.versao_atual,
      lock_version: document.lock_version,
      autor_id: document.autor_id,
      atualizado_por: document.atualizado_por,
      criado_em: document.criado_em,
      atualizado_em: document.atualizado_em
    };
    this.#documents = [summary, ...this.#documents.filter((item) => item.id !== document.id)]
      .sort((a, b) => b.atualizado_em.localeCompare(a.atualizado_em));
  }

  #findSummary(id: string): DocumentSummary | null {
    return this.#documents.find((item) => item.id === id) ?? null;
  }

  #authorLabel(authorId: string | null): string {
    if (authorId === this.#session?.user.id) return this.#session.user.email || "Você";
    return authorId ? "Outro editor" : "Não identificado";
  }

  #safeDate(value: string): string {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? "data não informada" : formatDate.format(date);
  }

  #setDocumentRoute(id: string | null): void {
    const url = new URL(location.href);
    url.searchParams.set("view", "documents");
    if (id) url.searchParams.set("documento", id);
    else url.searchParams.delete("documento");
    history.replaceState(null, "", url);
  }

  #errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : "Não foi possível concluir a operação.";
  }

  #toast(message: string): void {
    const toast = byId<HTMLElement>("toast");
    toast.textContent = message;
    toast.classList.add("visible");
    window.setTimeout(() => toast.classList.remove("visible"), 3200);
  }
}

function documentNode<K extends keyof HTMLElementTagNameMap>(tag: K, className = ""): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (className) element.className = className;
  return element;
}

void new DocumentsController().start().catch((error: unknown) => {
  console.error("Falha ao iniciar o editor de cadernos", error);
});
