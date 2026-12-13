import type { WebContents } from "electron";
import type { BrowserReadResult } from "@whaleshark/protocol";

type Page = Pick<BrowserReadResult, "text" | "next" | "truncated">;

// Electron runs this function's source in an isolated world. Only the two integers cross into it.
function collect(from: number, budget: number): Page {
  const root = document.documentElement;
  let node: Node | null = root;
  let nodes = 5000;
  let remaining = 1024 * 1024;
  let position = 0;
  let text = "";
  let space = false;
  const end = (truncated: boolean, next: number | null = null) => ({ text, next, truncated });
  function emit(char: string, bytes: number) {
    if (position >= 1048576) return false;
    if (position >= from) {
      if (position - from >= 6000 || bytes > budget) return false;
      text += char;
      budget -= bytes;
    }
    position++;
    return true;
  }
  while (node) {
    if (!nodes--) return end(true);
    let descend = true;
    if (node instanceof Element) {
      const style = getComputedStyle(node);
      descend =
        !node.matches(
          "script,style,noscript,template,iframe,frame,object,embed,input,textarea,select,datalist,[inert],[hidden],[aria-hidden=true],[role=textbox],[role=searchbox],[data-secret],[data-private]",
        ) &&
        !(node instanceof HTMLElement && node.isContentEditable) &&
        style.display !== "none" &&
        style.visibility === "visible" &&
        style.contentVisibility !== "hidden" &&
        style.opacity !== "0" &&
        !["disc", "circle", "square"].includes(style.getPropertyValue("-webkit-text-security"));
      if (descend && (node.localName === "br" || !style.display.startsWith("inline"))) space = true;
    } else if (node instanceof Text && node.length) {
      const range = document.createRange();
      range.setStart(node, 0);
      range.setEnd(node, Math.min(node.length, 4096));
      const bounds = range.getBoundingClientRect();
      if (bounds.width && bounds.height) {
        for (let start = 0; start < node.length;) {
          let chunk = node.substringData(start, Math.min(4096, remaining + 1));
          if (start + chunk.length < node.length && /[\uD800-\uDBFF]$/.test(chunk))
            chunk = chunk.slice(0, -1);
          if (!chunk) return end(true);
          start += chunk.length;
          for (let char of chunk) {
            const point = char.codePointAt(0)!;
            const bytes = point < 128 ? 1 : point < 2048 ? 2 : point < 65536 ? 3 : 4;
            remaining -= bytes;
            if (remaining < 0) return end(true);
            if (char === " ") {
              space = true;
              continue;
            }
            if (space && position && !emit(" ", 1))
              return end(true, position < 1048576 ? position : null);
            space = false;
            const marker = /[\p{Cc}\p{Cs}\p{Bidi_Control}]/u.test(char);
            if (marker) char = "�";
            const escaped = char === '"' || char === "\\";
            if (!emit(char, marker ? 3 : escaped ? 2 : bytes))
              return end(true, position < 1048576 ? position : null);
          }
        }
      }
    }
    if (descend && node.firstChild) node = node.firstChild;
    else {
      while (node && node !== root && !node.nextSibling) {
        node = node.parentNode;
        if (node instanceof Element && !getComputedStyle(node).display.startsWith("inline"))
          space = true;
      }
      node = node === root ? null : (node?.nextSibling ?? null);
    }
  }
  return end(false);
}

export async function readPage(
  wc: WebContents,
  from: number,
  signal?: AbortSignal,
): Promise<BrowserReadResult> {
  signal?.throwIfAborted();
  if (!Number.isSafeInteger(from) || from < 0 || from > 1048576) throw Error("Invalid offset");
  const address = new URL(wc.getURL());
  const url = address.origin + address.pathname;
  const title = Array.from(wc.getTitle().slice(0, 240))
    .slice(0, 120)
    .join("")
    .replace(/[\p{Cc}\p{Cs}\p{Bidi_Control}]/gu, "�");
  const metadata = { part: "text" as const, url, title };
  const budget =
    8192 -
    Buffer.byteLength(JSON.stringify({ ...metadata, text: "", next: 1048576, truncated: false }));
  if (budget < 4) throw Error("Invalid address");
  const code = "(" + collect.toString() + ")(" + from + "," + budget + ")";
  const { text, next, truncated }: Page = await wc.executeJavaScriptInIsolatedWorld(
    1002,
    [{ code }],
    false,
  );
  signal?.throwIfAborted();
  if (wc.isDestroyed() || wc.getURL() !== address.href) throw Error("Document changed");
  return { ...metadata, text, next, truncated };
}
