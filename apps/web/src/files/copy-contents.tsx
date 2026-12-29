import { Check, ClipboardCopy, LoaderCircle } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { copiedFor } from "../ui/CopyButton";
import { IconButton } from "../ui/IconButton";
import type { OpenFile } from "./document";
import type { FilesStore } from "./store";

type Progress = "reading" | "copied" | "failed";

const icons: Partial<Record<Progress, ReactNode>> = {
  reading: <LoaderCircle className="motion-safe:animate-spin" />,
  copied: <Check />,
};

/**
 * A button that copies the text of a file as the server gave it, after reading what is not here
 * yet, and the words on how that went.
 */
export function useCopyContents(file: OpenFile, store: FilesStore) {
  const [progress, setProgress] = useState<Progress | null>(null);
  useEffect(() => {
    if (progress !== "copied") return;
    const timer = setTimeout(() => setProgress(null), copiedFor);
    return () => clearTimeout(timer);
  }, [progress]);
  const copy = async () => {
    if (progress === "reading") return;
    setProgress("reading");
    try {
      await navigator.clipboard.writeText(await store.contents());
      setProgress("copied");
    } catch {
      setProgress("failed");
    }
  };
  const isOffered = file.kind === "text" && file.version !== undefined && file.size > 0;
  const button = isOffered ? (
    <IconButton
      className={progress ? undefined : "row-action"}
      label={progress === "copied" ? "Copied" : "Copy contents"}
      tooltip={file.fitsInMemory ? undefined : "This file is too large to copy"}
      icon={(progress && icons[progress]) ?? <ClipboardCopy />}
      aria-busy={progress === "reading"}
      disabled={!file.fitsInMemory}
      focusableWhenDisabled
      onClick={() => void copy()}
    />
  ) : null;
  const words =
    progress === "copied" ? (
      <span className="sr-only">Copied contents</span>
    ) : progress === "failed" ? (
      <div>Could not copy contents.</div>
    ) : null;
  return { button, words } as const;
}
