import { describe, expect, it } from "vitest";
import { MAX_IMAGE_BYTES, safeImageFileName, validateImageFile } from "./attachments";

describe("validação de imagens", () => {
  it("aceita tipos previstos e rejeita tipo perigoso", () => {
    expect(() => validateImageFile(new File(["png"], "imagem.png", { type: "image/png" }))).not.toThrow();
    expect(() => validateImageFile(new File(["svg"], "imagem.svg", { type: "image/svg+xml" }))).toThrow("Formato não permitido");
  });

  it("rejeita arquivo acima de 8 MiB", () => {
    const large = new File([new Uint8Array(MAX_IMAGE_BYTES + 1)], "grande.webp", { type: "image/webp" });
    expect(() => validateImageFile(large)).toThrow("até 8 MiB");
  });

  it("normaliza nome e deriva a extensão exclusivamente do MIME validado", () => {
    expect(safeImageFileName("Diagrama final.exe", "image/png")).toBe("Diagrama-final.png");
    expect(safeImageFileName("  medição contábil  ", "image/jpeg")).toBe("medicao-contabil.jpg");
    expect(() => safeImageFileName("imagem.svg", "image/svg+xml")).toThrow("extensão segura");
  });
});

