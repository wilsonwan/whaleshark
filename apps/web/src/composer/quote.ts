import { createContext } from "react";

export const QuoteContext = createContext<((text: string, focus: boolean) => void) | null>(null);

export function quotedReply(quote: string | undefined, reply: string) {
  if (!quote) return reply;
  const block = quote
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => "> " + line)
    .join("\n");
  return reply ? block + "\n\n" + reply : block;
}

export function selectedMessage(root: HTMLElement) {
  const selection = root.ownerDocument.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return;
  const range = selection.getRangeAt(0);
  const node = range.commonAncestorContainer;
  const body = (node instanceof Element ? node : node.parentElement)?.closest("[data-quote-body]");
  if (!body || !root.contains(body)) return;
  const text = selection.toString();
  if (text.trim()) return { body, text };
}
