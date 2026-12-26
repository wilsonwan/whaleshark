import { Check, Copy } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { IconButton } from "./IconButton";

export const copiedFor = 2000;

export function CopyButton({
  what,
  write,
  disabled = false,
}: {
  what: "code" | "table" | "picture";
  write: () => Promise<void> | undefined;
  disabled?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    try {
      const pending = write();
      if (!pending) return;
      await pending;
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), copiedFor);
    } catch {
      setCopied(false);
    }
  };
  return (
    <>
      <IconButton
        label={copied ? "Copied" : `Copy ${what}`}
        icon={copied ? <Check /> : <Copy />}
        onClick={() => void copy()}
        disabled={disabled}
        focusableWhenDisabled
      />
      <span role="status" className="sr-only">
        {copied ? `Copied ${what}` : ""}
      </span>
    </>
  );
}
