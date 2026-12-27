import {
  errorCode,
  maxHeardAs,
  wordListEntrySchema,
  type WordListTerm,
} from "@whaleshark/protocol";
import { X } from "lucide-react";
import { useId, useState, useSyncExternalStore } from "react";
import { dictationMessage } from "../dictation/display";
import { useDictationSource, type DictationSource } from "../dictation/source";
import type { Failure } from "../sessions";
import { Button } from "../ui/Button";
import { Dialog, DialogClose } from "../ui/Dialog";
import { IconButton } from "../ui/IconButton";
import { Input } from "../ui/Input";
import { Revealed } from "../ui/Revealed";

export type TermAction = { opener: HTMLElement } & (
  | { kind: "add" }
  | { kind: "edit" | "delete"; entry: WordListTerm; stale?: boolean }
);
export const fullList = "This list is full. It holds 500 words.";
export const updateServer = "The server is too old for word lists.";

function failureMessage({ code, message }: Failure) {
  switch (code) {
    case errorCode.wordListFull:
      return fullList;
    case errorCode.termExists:
      return "This word is already in this list";
    case errorCode.heardAsTaken:
      return "Another word is heard as this";
    case errorCode.unknownMethod:
      return updateServer;
    default:
      return dictationMessage(message);
  }
}

interface WriteState {
  pending: boolean;
  failure?: { project: string | null; message: string };
}

function writes() {
  let state: WriteState = { pending: false };
  const listeners = new Set<() => void>();
  function publish(next: WriteState) {
    state = next;
    for (const listener of listeners) listener();
  }
  return {
    snapshot: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    begin: () => {
      if (state.pending) return false;
      publish({ pending: true });
      return true;
    },
    finish: (project: string | null, failure?: Failure) => {
      publish({
        pending: false,
        failure: failure && { project, message: failureMessage(failure) },
      });
    },
  };
}

const bySource = new WeakMap<DictationSource, ReturnType<typeof writes>>();

export function useTermWrite(project: string | null) {
  const source = useDictationSource();
  let store = bySource.get(source);
  if (!store) {
    store = writes();
    bySource.set(source, store);
  }
  const { pending, failure } = useSyncExternalStore(store.subscribe, store.snapshot);
  return {
    pending,
    failure: failure?.project === project ? failure.message : undefined,
    begin: store.begin,
    finish: store.finish,
  };
}

const fieldMessages = new Map([
  ["expected valid Unicode", "Some characters are not valid."],
  ["expected no control characters or line breaks", "Remove line breaks and hidden characters."],
  ["expected 1 to 64 characters", "Use 1 to 64 characters."],
  ["expected a letter or digit", "Include a letter or digit."],
  ["expected at most four words", "Use at most 4 words."],
]);

function Spelling({
  label,
  value,
  change,
  errors,
}: {
  label: string;
  value: string;
  change: (value: string) => void;
  errors: string[];
}) {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      <label htmlFor={id}>{label}</label>
      <Input
        id={id}
        value={value}
        aria-invalid={errors.length > 0}
        aria-describedby={errors.length ? id + "-errors" : undefined}
        onChange={(event) => change(event.target.value)}
        onPaste={(event) => {
          const pasted = event.clipboardData.getData("text/plain");
          if (!/[\r\n]/u.test(pasted)) return;
          event.preventDefault();
          const { selectionStart, selectionEnd } = event.currentTarget;
          // Single-line inputs strip CR and LF before validation.
          change(
            value.slice(0, selectionStart ?? 0) +
              pasted.replace(/\r\n?|\n/gu, "\u2028") +
              value.slice(selectionEnd ?? value.length),
          );
        }}
      />
      {errors.length > 0 && (
        <p id={id + "-errors"} role="alert" className="text-small text-error">
          {errors.join(" ")}
        </p>
      )}
    </div>
  );
}

export function TermDialog({
  action,
  close,
  name,
  project,
  refresh,
  selectId,
}: {
  action: TermAction;
  close: () => void;
  name: string;
  project: string | null;
  refresh: () => void;
  selectId: string;
}) {
  const source = useDictationSource();
  const entry = action.kind === "add" ? undefined : action.entry;
  const [term, setTerm] = useState(entry?.term ?? "");
  const [heardAs, setHeardAs] = useState(entry?.heardAs ?? []);
  const { pending, failure, begin, finish } = useTermWrite(project);
  const [submitted, setSubmitted] = useState(false);
  const parsed = wordListEntrySchema.safeParse({ term, heardAs });
  const errors = (index?: number) => {
    if (!submitted || parsed.success) return [];
    const messages = parsed.error.issues
      .filter(({ path }) => (index === undefined ? path[0] === "term" : path[1] === index))
      .map(({ message }) => fieldMessages.get(message) ?? message);
    if (index !== undefined && parsed.error.issues.some((issue) => issue.path.length === 0)) {
      const single = wordListEntrySchema.safeParse({ term, heardAs: [heardAs[index]] });
      if (!single.success && single.error.issues.some((issue) => issue.path.length === 0))
        messages.push("Use something other than the word itself.");
    }
    return messages;
  };
  async function save() {
    setSubmitted(true);
    if (!parsed.success || !begin()) return;
    const original = entry && { term: entry.term, heardAs: entry.heardAs };
    const outcome =
      action.kind === "delete"
        ? await source.removeTerm({ id: action.entry.id, original })
        : action.kind === "edit"
          ? await source.updateTerm({ id: action.entry.id, original, ...parsed.data })
          : await source.addTerm({ project, ...parsed.data });
    finish(project, outcome.ok ? undefined : outcome.failure);
    if (outcome.ok) close();
    else if (outcome.failure.code === errorCode.notFound) refresh();
  }
  const deleting = action.kind === "delete";
  const stale = action.kind === "edit" && action.stale;
  const message = stale
    ? "This word changed or was removed. Copy your edits before closing."
    : failure;
  return (
    <Dialog
      open
      title={
        deleting ? (
          <Revealed text={`Delete ${action.entry.term} from ${name}?`} />
        ) : entry ? (
          "Edit word"
        ) : (
          "Add a word"
        )
      }
      onOpenChange={(open) => {
        if (open) return;
        if (failure) finish(project);
        close();
      }}
      finalFocus={() =>
        action.opener.isConnected ? action.opener : document.getElementById(selectId)
      }
      footer={
        <>
          <DialogClose>
            <Button>Cancel</Button>
          </DialogClose>
          <Button variant="primary" disabled={pending || stale} onClick={() => void save()}>
            {deleting ? "Delete" : "Save"}
          </Button>
        </>
      }
    >
      {!deleting && (
        <>
          <Spelling label="Word" value={term} change={setTerm} errors={errors()} />
          <p className="text-small text-muted">
            If dictation often hears it wrong, add what it writes instead, up to {maxHeardAs} times.
          </p>
          {heardAs.map((text, index) => (
            <div key={index} className="flex items-start gap-2">
              <Spelling
                label="Heard as"
                value={text}
                change={(next) => setHeardAs(heardAs.with(index, next))}
                errors={errors(index)}
              />
              <IconButton
                className="mt-6"
                label={`Remove heard as ${index + 1}`}
                icon={<X />}
                onClick={() => setHeardAs(heardAs.filter((_, i) => i !== index))}
              />
            </div>
          ))}
          <Button
            disabled={heardAs.length >= maxHeardAs}
            onClick={() => setHeardAs([...heardAs, ""])}
          >
            Add “heard as”
          </Button>
        </>
      )}
      {message && (
        <p role="alert" className="text-error wrap-anywhere">
          <Revealed text={message} />
        </p>
      )}
    </Dialog>
  );
}
