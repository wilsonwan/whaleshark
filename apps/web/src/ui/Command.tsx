import { useState } from "react";
import { Button } from "./Button";

export function CopyButton({ text, children }: { text: string; children: string }) {
  const [status, setStatus] = useState<"copied" | "failed">();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setStatus("copied");
    } catch {
      setStatus("failed");
    }
  };
  return (
    <span className="flex shrink-0 items-center gap-2">
      <Button size="small" onClick={() => void copy()}>
        {children}
      </Button>
      {status === "copied" ? <span role="status">Copied</span> : null}
      {status === "failed" ? (
        <span role="alert" className="text-error">
          Could not copy
        </span>
      ) : null}
    </span>
  );
}

/** A command for the person to run in a terminal. */
export function Command({ text }: { text: string }) {
  return (
    <div className="flex flex-col items-start gap-2 rounded-card bg-fill px-3.5 py-2.5">
      <code className="font-code text-code select-text wrap-anywhere">{text}</code>
      <CopyButton text={text}>Copy command</CopyButton>
    </div>
  );
}
