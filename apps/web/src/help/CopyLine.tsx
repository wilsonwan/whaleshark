import { Button } from "../ui/Button";
import { useCopy } from "./copy";

/** A command to run in a terminal, with a button that copies it. */
export function CopyLine({ text }: { text: string }) {
  const [copied, copy] = useCopy();
  return (
    <>
      <div className="flex items-center gap-2 rounded-card bg-fill py-2 pr-2 pl-3.5">
        <code className="max-h-24 min-w-0 flex-1 overflow-y-auto text-code select-text wrap-anywhere">
          {text}
        </code>
        <Button size="small" onClick={() => void copy(text)}>
          {copied === "copied" ? "Copied" : "Copy"}
        </Button>
      </div>
      {copied === "failed" && (
        <p role="alert" className="text-small text-error">
          Could not copy it. Select the text instead.
        </p>
      )}
    </>
  );
}
