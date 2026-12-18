import { useState } from "react";

/** Copies text, and says how the last copy went: null until the first one ends. */
export function useCopy() {
  const [copied, setCopied] = useState<"copied" | "failed" | null>(null);
  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied("copied");
    } catch {
      setCopied("failed");
    }
  }
  return [copied, copy] as const;
}
