import { describe, expect, it, vi } from "vitest";
import { DebouncedSaver, type SaveState } from "./autosave";

describe("DebouncedSaver", () => {
  it("salva apenas o último conteúdo após o debounce", async () => {
    vi.useFakeTimers();
    const save = vi.fn(async () => undefined);
    const saver = new DebouncedSaver({ delayMs: 200, save });

    saver.schedule("primeiro");
    saver.schedule("segundo");
    await vi.advanceTimersByTimeAsync(200);

    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith("segundo");
    vi.useRealTimers();
  });

  it("permite salvar imediatamente com flush", async () => {
    const save = vi.fn(async () => undefined);
    const states: SaveState[] = [];
    const saver = new DebouncedSaver({ save, onStateChange: ({ state }) => states.push(state) });

    saver.schedule({ texto: "rascunho" });
    await saver.flush();

    expect(save).toHaveBeenCalledWith({ texto: "rascunho" });
    expect(states).toEqual(["pending", "saving", "saved"]);
    expect(saver.hasPendingChanges()).toBe(false);
  });

  it("mantém o conteúdo pendente quando o backend falha", async () => {
    const save = vi.fn(async () => {
      throw new Error("offline");
    });
    const saver = new DebouncedSaver({ save });

    saver.schedule("conteúdo");
    await expect(saver.flush()).rejects.toThrow("offline");
    expect(saver.hasPendingChanges()).toBe(true);
  });

  it("serializa uma edição feita enquanto o primeiro save está em andamento", async () => {
    let releaseFirst: (() => void) | undefined;
    const firstSave = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const order: string[] = [];
    const save = vi.fn(async (value: string) => {
      order.push(`início:${value}`);
      if (value === "primeiro") await firstSave;
      order.push(`fim:${value}`);
    });
    const saver = new DebouncedSaver({ save });

    saver.schedule("primeiro");
    const running = saver.flush();
    saver.schedule("segundo");
    const queued = saver.flush();
    releaseFirst?.();
    await Promise.all([running, queued]);

    expect(order).toEqual([
      "início:primeiro",
      "fim:primeiro",
      "início:segundo",
      "fim:segundo"
    ]);
  });
});
