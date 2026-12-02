import { describe, expect, it } from "vitest";
import { handleToolbarKeyboardNavigation } from "./accessibility";

describe("navegação acessível da barra de ferramentas", () => {
  it("move o foco com setas, Home e End e ignora controles desabilitados", () => {
    const toolbar = document.createElement("div");
    toolbar.innerHTML = `<button id="a">A</button><button disabled>B</button><select id="c"><option>C</option></select><button id="d">D</button>`;
    document.body.append(toolbar);
    const first = toolbar.querySelector<HTMLButtonElement>("#a")!;
    const select = toolbar.querySelector<HTMLSelectElement>("#c")!;
    const last = toolbar.querySelector<HTMLButtonElement>("#d")!;
    first.focus();
    expect(handleToolbarKeyboardNavigation(toolbar, new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }))).toBe(true);
    expect(document.activeElement).toBe(select);
    expect(handleToolbarKeyboardNavigation(toolbar, new KeyboardEvent("keydown", { key: "End" }))).toBe(true);
    expect(document.activeElement).toBe(last);
    expect(handleToolbarKeyboardNavigation(toolbar, new KeyboardEvent("keydown", { key: "Home" }))).toBe(true);
    expect(document.activeElement).toBe(first);
    toolbar.remove();
  });
});
