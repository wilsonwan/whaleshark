import { Check, Copy } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { copiedFor } from "../../ui/CopyButton";
import { IconButton } from "../../ui/IconButton";

export function CopyReport({ text }: { text: (() => string) | undefined }) {
  const [state, setState] = useState<"copied" | "refused">();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  async function copy() {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text());
      clearTimeout(timer.current);
      setState("copied");
      timer.current = setTimeout(() => setState(undefined), copiedFor);
    } catch {
      clearTimeout(timer.current);
      setState("refused");
    }
  }
  return (
    <span className="flex min-w-0 items-center gap-2">
      <span role="status" className={state === "refused" ? "text-small text-error" : "sr-only"}>
        {state === "copied"
          ? "The report was copied."
          : state === "refused"
            ? "The clipboard is not available."
            : ""}
      </span>
      <IconButton
        label={state === "copied" ? "Copied" : "Copy the report"}
        icon={state === "copied" ? <Check /> : <Copy />}
        disabled={!text}
        focusableWhenDisabled
        onClick={() => void copy()}
      />
    </span>
  );
}
