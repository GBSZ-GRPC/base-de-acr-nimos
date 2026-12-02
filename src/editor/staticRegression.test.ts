import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (path: string): string => readFileSync(resolve(process.cwd(), path), "utf8");

describe("regressão das áreas existentes", () => {
  it("mantém catálogo, manutenção e cadernos na navegação", () => {
    const html = read("dist/index.html");
    const css = read("dist/styles.css");
    expect(html).toContain('data-view="catalog"');
    expect(html).toContain('data-view="maintenance"');
    expect(html).toContain('data-view="documents"');
    expect(html).toContain('id="search"');
    expect(html).toContain('id="filter-notebook"');
    expect(html).toContain('id="filter-version"');
    expect(html).toContain('id="filter-type"');
    expect(html).toContain('class="testing-badge">Em testes</span>');
    expect(html).not.toContain('class="brand-mark"');
    expect(html).not.toContain("Dicionário de dados");
    expect(css).toContain("select option, select optgroup { color: #000; background: #fff; }");
    expect(html).toContain('id="maintenance-search"');
    expect(html).toContain('id="use-full-acronym-calculation"');
    expect(html).toContain('id="formula-source-state"');
  });

  it("mantém os módulos legados de busca, filtros e manutenção no pacote", () => {
    const catalog = read("dist/app.js");
    const maintenance = read("dist/maintenance.js");
    expect(catalog).toMatch(/search|filter/i);
    expect(catalog).toContain("acronym-item");
    expect(catalog).toContain('from("api_v1_acronimos_cadernos")');
    expect(catalog).toContain("recordNotebooks");
    expect(maintenance).toMatch(/create|update|delete|remove/i);
    expect(maintenance).toContain("maintenance");
  });
});
