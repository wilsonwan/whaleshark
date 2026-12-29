import { missionLibraryPathSchema } from "@whaleshark/protocol";
import { Folder } from "lucide-react";
import { useId, useRef, useState } from "react";
import { Input } from "../ui/Input";
import { Failure } from "./rows";

/** A row to name a folder in. It makes it on Enter and when the field is left. */
export function NewFolder({
  folder,
  make,
  onEnd,
}: {
  /** The folder it is made in, empty for all files. */
  folder: string;
  /** Resolves to why it was not made, or to an empty text. */
  make: (path: string) => Promise<string>;
  /** Called when nothing is made. */
  onEnd: () => void;
}) {
  const [name, setName] = useState("");
  const [problem, setProblem] = useState("");
  const isBusy = useRef(false);
  const id = useId();
  const finish = async () => {
    if (isBusy.current) return;
    const words = name.trim();
    if (!words) return onEnd();
    const path = folder ? `${folder}/${words}` : words;
    if (words.includes("/")) return setProblem("A name cannot have a “/” in it.");
    if (!missionLibraryPathSchema.safeParse(path.normalize("NFC")).success)
      return setProblem("The project cannot keep a folder with this name here.");
    isBusy.current = true;
    setProblem(await make(path));
    isBusy.current = false;
  };
  return (
    <div className="flex min-w-0 flex-col gap-1 py-1.5">
      <div className="flex min-w-0 items-center gap-2.5">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-row bg-control text-muted">
          <Folder aria-hidden className="size-4.5 stroke-[1.5]" />
        </span>
        <Input
          autoFocus
          aria-label="Name of the new folder"
          aria-invalid={!!problem}
          aria-describedby={problem ? id : undefined}
          placeholder="Name of the folder"
          value={name}
          onChange={(event) => {
            setName(event.target.value);
            setProblem("");
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Enter") {
              event.preventDefault();
              void finish();
            } else if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              isBusy.current = true;
              onEnd();
            }
          }}
          onBlur={() => void finish()}
        />
      </div>
      <div id={id}>
        <Failure>{problem}</Failure>
      </div>
    </div>
  );
}
