import { memo, useEffect, useRef } from "react";

function selectionText(fragment: DocumentFragment) {
  const walker = document.createTreeWalker(fragment, NodeFilter.SHOW_TEXT);
  let previous: Element | null = null;
  let text = "";
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (!node.nodeValue) continue;
    const block =
      node.parentElement?.closest(
        "[data-leaf], div, p, pre, li, tr, blockquote, article, section, h1, h2, h3, h4, h5, h6",
      ) ?? null;
    if (text && block !== previous) text += "\n";
    text += node.nodeValue;
    previous = block;
  }
  return text;
}

function copyFormulas(event: ClipboardEvent) {
  const selection = document.getSelection();
  if (
    event.defaultPrevented ||
    !event.clipboardData ||
    !selection ||
    selection.rangeCount !== 1 ||
    selection.isCollapsed
  )
    return;
  const range = selection.getRangeAt(0);
  const root = range.commonAncestorContainer;
  const within = (root instanceof Element ? root : root.parentElement)?.closest<HTMLElement>(
    "[data-formula]",
  );
  let text = within?.dataset.formula;
  if (!text) {
    if (!(root instanceof Element) || !root.querySelector("[data-formula]")) return;
    const fragment = range.cloneContents();
    const formulas = fragment.querySelectorAll<HTMLElement>("[data-formula]");
    if (!formulas.length) return;
    for (const formula of formulas) formula.replaceWith(formula.dataset.formula!);
    // Linked files, threads and projects are buttons whose words belong to the answer.
    for (const control of fragment.querySelectorAll('button:not(.select-text), [role="status"]'))
      control.remove();
    for (const br of fragment.querySelectorAll("br")) br.replaceWith("\n");
    for (const cell of fragment.querySelectorAll("th, td")) {
      if (cell.previousElementSibling?.matches("th, td")) cell.before("\t");
    }
    text = selectionText(fragment);
  }
  event.clipboardData.setData("text/plain", text);
  event.preventDefault();
}

let mounted = 0;

export const Formula = memo(function Formula({
  value,
  display,
}: {
  value: string;
  display: boolean;
}) {
  useEffect(() => {
    if (++mounted === 1) document.addEventListener("copy", copyFormulas);
    return () => {
      if (--mounted === 0) document.removeEventListener("copy", copyFormulas);
    };
  }, []);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const element = ref.current!;
    element.textContent = value;
    let active = true;
    void import("./typeset")
      .then(({ typeset }) => {
        if (active) typeset(element, value, display);
      })
      .catch(() => {
        if (active) element.textContent = value;
      });
    return () => {
      active = false;
    };
  }, [value, display]);
  return (
    <span
      ref={ref}
      data-reading-length={value.length}
      data-formula={value}
      className={
        display
          ? "block max-w-full overflow-x-auto overflow-y-hidden overscroll-contain -my-1 py-1 whitespace-pre-wrap [&_.katex-display]:m-0! [&_.katex-display]:w-max [&_.katex-display]:min-w-full"
          : "inline-block max-w-full overflow-x-auto overflow-y-hidden overscroll-contain -my-1 py-1 align-middle whitespace-nowrap [&_.katex]:whitespace-nowrap"
      }
    />
  );
});
