import { missionIndexFile, missionLimits } from "@whaleshark/protocol";
import { ArrowLeft } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { IconButton } from "../../ui/IconButton";
import { Failure } from "../rows";
import { useSettings } from "./context";
import type { SaveOutcome } from "./drafts";
import { LongText } from "./LongText";
import { fileTitle } from "./MemoryFiles";
import { isConflict, wordsOf } from "./saving";

/** One file of the memory in the place of their list. */
export function MemoryFile({ name }: { name: string }) {
  const { project, detail, locked, drafts, ask, openFile } = useSettings();
  const { store, id } = project;
  const listed = detail.files.find((file) => file.name === name)?.updatedAt;
  const [read, setRead] = useState<{ text: string; updatedAt: number | null }>();
  const [problem, setProblem] = useState("");
  const back = useRef<HTMLButtonElement>(null);
  const title = fileTitle(name);
  const isAway = locked === "away";
  const draft = drafts.of(`memory/${name}`, { label: title, section: "memory" });

  const leave = () => {
    const { written } = draft.read();
    if (written === undefined) openFile(undefined);
    else ask(draft, () => openFile(undefined));
  };
  useEffect(() => {
    back.current?.focus();
  }, []);
  useEffect(() => {
    if (isAway) return;
    let isLeft = false;
    if (listed === undefined) {
      if (draft.read().written === undefined) openFile(undefined);
      else setRead({ text: "", updatedAt: null });
      return;
    }
    store.call("missions.readFile", { id, name }).then(
      (file) => {
        if (isLeft) return;
        setRead(file);
        setProblem("");
      },
      (failure: unknown) => {
        if (!isLeft) setProblem(`This file could not be read. ${wordsOf(failure)}`);
      },
    );
    return () => {
      isLeft = true;
    };
  }, [store, id, name, listed, isAway, draft, openFile]);

  async function save(text: string): Promise<SaveOutcome> {
    try {
      const ifUpdatedAt = read!.updatedAt;
      await store.call("missions.writeFile", { id, name, text, ifUpdatedAt });
      setRead(await store.call("missions.readFile", { id, name }));
      return undefined;
    } catch (failure) {
      return isConflict(failure) ? "stale" : { failure: wordsOf(failure) };
    }
  }
  return (
    <div
      className="flex min-w-0 flex-col gap-3"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing)
          return;
        event.preventDefault();
        event.stopPropagation();
        leave();
      }}
    >
      <div className="-ms-1.5 flex min-w-0 items-center gap-1.5">
        <IconButton
          ref={back}
          label="Back to the files"
          icon={<ArrowLeft />}
          onMouseDown={(event) => event.preventDefault()}
          onClick={leave}
        />
        <h4 className="min-w-0 truncate text-ui font-medium">{title}</h4>
      </div>
      <Failure>{problem}</Failure>
      {read ? (
        <LongText
          name={`memory/${name}`}
          label={title}
          text={read.text}
          limit={name === missionIndexFile ? missionLimits.index : missionLimits.file}
          isTall
          onLeave={() => openFile(undefined)}
          save={save}
        />
      ) : (
        !problem && (
          <p role="status" className="text-small text-muted">
            {isAway ? "This file can be read once the computer is back." : "Reading the file…"}
          </p>
        )
      )}
    </div>
  );
}
