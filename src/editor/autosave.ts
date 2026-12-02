export type SaveState = "idle" | "pending" | "saving" | "saved" | "error" | "conflict";

export interface SaveStateDetail {
  state: SaveState;
  message?: string;
}

export interface DebouncedSaverOptions<T> {
  delayMs?: number;
  save: (value: T) => Promise<void>;
  onStateChange?: (detail: SaveStateDetail) => void;
}

export class DebouncedSaver<T> {
  readonly #delayMs: number;
  readonly #save: (value: T) => Promise<void>;
  readonly #onStateChange: (detail: SaveStateDetail) => void;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #pending: T | null = null;
  #running: Promise<void> | null = null;

  constructor(options: DebouncedSaverOptions<T>) {
    this.#delayMs = options.delayMs ?? 1200;
    this.#save = options.save;
    this.#onStateChange = options.onStateChange ?? (() => undefined);
  }

  schedule(value: T): void {
    this.#pending = value;
    if (this.#timer) clearTimeout(this.#timer);
    this.#onStateChange({ state: "pending" });
    this.#timer = setTimeout(() => {
      this.#timer = null;
      void this.flush().catch(() => undefined);
    }, this.#delayMs);
  }

  async flush(): Promise<void> {
    if (this.#timer) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
    if (this.#running) {
      await this.#running;
      if (this.#pending !== null) await this.flush();
      return;
    }
    if (this.#pending === null) return;

    const value = this.#pending;
    this.#pending = null;
    this.#onStateChange({ state: "saving" });
    this.#running = this.#save(value);
    try {
      await this.#running;
      this.#onStateChange({ state: this.#pending === null ? "saved" : "pending" });
    } catch (error) {
      if (this.#pending === null) this.#pending = value;
      const conflict = error instanceof Error && error.name === "DocumentConflictError";
      this.#onStateChange({
        state: conflict ? "conflict" : "error",
        message: error instanceof Error ? error.message : "Não foi possível salvar."
      });
      throw error;
    } finally {
      this.#running = null;
    }
  }

  hasPendingChanges(): boolean {
    return this.#pending !== null || this.#running !== null;
  }

  cancel(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    this.#pending = null;
    this.#onStateChange({ state: "idle" });
  }
}
