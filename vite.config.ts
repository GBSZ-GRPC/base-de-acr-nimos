import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  build: {
    emptyOutDir: false,
    lib: {
      entry: resolve(import.meta.dirname, "src/editor/main.ts"),
      formats: ["es"],
      fileName: () => "editor.js"
    },
    outDir: resolve(import.meta.dirname, "dist"),
    sourcemap: false
  },
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.ts", "server/**/*.test.mjs"],
    exclude: [
      "src/editor/medicaoFisicaCatalog.test.ts",
      "src/editor/pldCatalog.test.ts",
      "src/editor/superhumanReconciliation.test.ts"
    ],
    restoreMocks: true
  }
});
