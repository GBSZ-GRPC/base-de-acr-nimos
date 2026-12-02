const FOCUSABLE_SELECTOR = [
  "button:not([disabled])",
  "select:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "a[href]",
  "summary"
].join(",");

export const handleToolbarKeyboardNavigation = (container: HTMLElement, event: KeyboardEvent): boolean => {
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return false;
  const elements = [...container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)]
    .filter((element) => !element.hidden && !element.closest("[hidden]") && element.getAttribute("aria-hidden") !== "true");
  if (!elements.length) return false;
  const current = Math.max(0, elements.indexOf(event.target as HTMLElement));
  const next = event.key === "Home"
    ? 0
    : event.key === "End"
      ? elements.length - 1
      : (current + (event.key === "ArrowRight" ? 1 : -1) + elements.length) % elements.length;
  event.preventDefault();
  elements[next]?.focus();
  return true;
};
