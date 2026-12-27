import { missionIndexFile, missionLimits } from "@whaleshark/protocol";
import { ChevronRight } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { Markdown } from "../markdown";
import { Button } from "../ui/Button";
import { cx, fieldLook } from "../ui/classes";
import { useCall } from "./act";
import { Failure } from "./rows";
import { MissionError, type MissionDetail, type Missions } from "../sessions";

/** Words that the person reads, and changes after a press. */
function Words({
  label,
  text,
  empty,
  limit,
  disabled,
  version = 0,
  save,
}: {
  label: string;
  text: string;
  empty: string;
  limit: number;
  disabled: boolean;
  version?: number;
  /** Resolves to whether it was saved. `from` is the version that was changed. */
  save: (text: string, from: number, original: string) => Promise<boolean>;
}) {
  const [written, write] = useState<string>();
  const [from, setFrom] = useState({ version, text, saved: false });
  const waiting = from.saved && version === from.version && version !== 0;
  const count = Array.from(written ?? "").length;
  if (written === undefined)
    return (
      <div className="flex min-w-0 flex-col items-start gap-2">
        {text.trim() ? (
          <div className="min-w-0 self-stretch text-small wrap-anywhere">
            <Markdown text={text} breaks />
          </div>
        ) : (
          <p className="text-small text-muted">{empty}</p>
        )}
        <Button
          size="small"
          aria-label={`Change ${label}`}
          disabled={disabled}
          onClick={() => {
            setFrom({ version, text, saved: false });
            write(text);
          }}
        >
          Change
        </Button>
      </div>
    );
  return (
    <form
      className="flex min-w-0 flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (disabled || waiting) return;
        const since = text === from.text ? version : from.version;
        void save(written, since, from.text).then((saved) => {
          if (!saved) return;
          setFrom({ text: written, version: since, saved: true });
          write((current) => (current === written ? undefined : current));
        });
      }}
    >
      <textarea
        autoFocus
        aria-label={label}
        className={cx(
          fieldLook,
          "field-sizing-content max-h-120 min-h-28 w-full resize-y px-3 py-2 text-small",
        )}
        value={written}
        disabled={disabled}
        onChange={(event) => write(event.target.value)}
      />
      {count > limit && (
        <p role="alert" className="text-small text-error">
          {count - limit} characters too long
        </p>
      )}
      <div className="flex gap-2">
        <Button
          type="submit"
          size="small"
          variant="primary"
          disabled={disabled || waiting || count > limit}
        >
          Save
        </Button>
        <Button size="small" variant="quiet" disabled={disabled} onClick={() => write(undefined)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

export function Rules({
  store,
  detail: { mission, files },
  disabled,
}: {
  store: Missions;
  detail: MissionDetail;
  disabled: boolean;
}) {
  const { failure, busy, call } = useCall(store);
  const { id, rules } = mission;
  const index = files.find(({ name }) => name === missionIndexFile);
  const others = files.filter(({ name }) => name !== missionIndexFile);
  return (
    <div className="flex flex-col gap-6">
      <section aria-label="Rules" className="flex flex-col gap-2">
        <h3 className="text-small font-medium text-muted">What the coordinator keeps to</h3>
        <Words
          label="Rules"
          text={rules}
          empty="No rules."
          limit={missionLimits.rules}
          disabled={disabled || busy}
          save={async (text, _, original) =>
            text === original ||
            !!(await call("missions.update", { id, rules: text, ifUnchanged: { rules: original } }))
          }
        />
        <Failure>{failure}</Failure>
      </section>
      <section aria-label="Memory" className="flex flex-col gap-2">
        <h3 className="text-small font-medium text-muted">What the coordinator remembers</h3>
        {index ? (
          <MemoryFile
            key={index.name}
            store={store}
            mission={id}
            file={index}
            disabled={disabled}
            limit={missionLimits.index}
          />
        ) : (
          <p className="text-small text-muted">Nothing yet.</p>
        )}
        {others.map((file) => (
          <FoldedFile key={file.name} store={store} mission={id} file={file} disabled={disabled} />
        ))}
      </section>
    </div>
  );
}

interface FileProps {
  store: Missions;
  mission: string;
  file: MissionDetail["files"][number];
  disabled: boolean;
}

const nameOf = (file: string) => file.replace(/\.md$/, "").replaceAll("-", " ");

function FoldedFile(props: FileProps) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
        className="-mx-1.5 flex min-h-7 w-fit items-center gap-2 rounded-row px-1.5 text-small hover:bg-hover"
      >
        {nameOf(props.file.name)}
        <ChevronRight
          aria-hidden
          className={cx("size-3.5 text-muted transition-[rotate]", open && "rotate-90")}
        />
      </button>
      <div id={id} hidden={!open}>
        {open && <MemoryFile {...props} limit={missionLimits.file} />}
      </div>
    </div>
  );
}

function MemoryFile({
  store,
  mission,
  file: { name, updatedAt },
  disabled,
  limit,
}: FileProps & { limit: number }) {
  const [read, setRead] = useState<{ text: string; updatedAt: number }>();
  const [problem, setProblem] = useState("");
  const { failure, busy, call } = useCall(store);
  useEffect(() => {
    if (disabled) return;
    let left = false;
    store.call("missions.readFile", { id: mission, name }).then(
      (file) => {
        if (left) return;
        setRead(file);
        setProblem("");
      },
      (error: unknown) => {
        if (left) return;
        const retry =
          "Could not open this project’s memory file. Close and reopen the project to try again.";
        setProblem(error instanceof MissionError ? `${retry} ${error.message}` : retry);
      },
    );
    return () => {
      left = true;
    };
  }, [store, mission, name, updatedAt, disabled]);
  if (!read)
    return problem ? (
      <Failure>{problem}</Failure>
    ) : (
      <p className="text-small text-muted">Loading…</p>
    );
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <Words
        label={name === missionIndexFile ? "Memory" : nameOf(name)}
        text={read.text}
        version={read.updatedAt}
        empty="Nothing yet."
        limit={limit}
        disabled={disabled || busy || read.updatedAt !== updatedAt}
        save={async (text, ifUpdatedAt) =>
          !!(await call("missions.writeFile", { id: mission, name, text, ifUpdatedAt }))
        }
      />
      <Failure>{failure}</Failure>
    </div>
  );
}
