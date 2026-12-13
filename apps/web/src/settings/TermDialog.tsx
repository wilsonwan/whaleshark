import {
  errorCode,
  maxHeardAs,
  wordListEntrySchema,
  type WordListTerm,
} from "@whaleshark/protocol";
import { X } from "lucide-react";
import { useId, useState } from "react";
import { dictationMessage } from "../dictation/display";
import { useDictationSource } from "../dictation/source";
import type { Failure } from "../sessions/project-actions";
import { Button } from "../ui/Button";
import { Dialog, DialogClose } from "../ui/Dialog";
import { IconButton } from "../ui/IconButton";
import { Input } from "../ui/Input";
import { Revealed } from "../ui/Revealed";

export type TermAction = { opener: HTMLElement } & (
  | { kind: "add" }
  | { kind: "edit" | "delete"; entry: WordListTerm }
);
export const fullList = "This list is full. It holds 500 terms.";
export const updateServer = "Update the server to use word lists.";

function failureMessage({ code, message }: Failure) {
  switch (code) {
    case errorCode.wordListFull:
      return fullList;
    case errorCode.termExists:
      return "This term is already in this list";
    case errorCode.heardAsTaken:
      return "Another term uses this spelling";
    case errorCode.unknownMethod:
      return updateServer;
    default:
      return dictationMessage(message);
  }
}

const fieldMessages = new Map([
  ["expected valid Unicode", "Use valid Unicode."],
  ["expected no control characters or line breaks", "Remove control characters and line breaks."],
  ["expected 1 to 64 characters", "Use 1 to 64 characters."],
  ["expected a letter or digit", "Include a letter or decimal digit."],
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
          change(
            value.slice(0, selectionStart ?? 0) +
              pasted +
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
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string>();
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
        messages.push("Use a spelling that differs from the term, ignoring case.");
    }
    return messages;
  };
  async function save() {
    if (pending) return;
    setSubmitted(true);
    setFailure(undefined);
    if (!parsed.success) return;
    setPending(true);
    const outcome =
      action.kind === "delete"
        ? await source.removeTerm({ id: action.entry.id })
        : action.kind === "edit"
          ? await source.updateTerm({ id: action.entry.id, ...parsed.data })
          : await source.addTerm({ project, ...parsed.data });
    setPending(false);
    if (outcome.ok) close();
    else {
      setFailure(failureMessage(outcome.failure));
      if (outcome.failure.code === errorCode.notFound) refresh();
    }
  }
  const deleting = action.kind === "delete";
  return (
    <Dialog
      open
      title={
        deleting ? (
          <Revealed text={`Delete ${action.entry.term} from ${name}?`} />
        ) : entry ? (
          "Edit term"
        ) : (
          "Add term"
        )
      }
      onOpenChange={(open) => {
        if (!open) close();
      }}
      finalFocus={() =>
        action.opener.isConnected ? action.opener : document.getElementById(selectId)
      }
      footer={
        <>
          <DialogClose>
            <Button>Cancel</Button>
          </DialogClose>
          <Button variant="primary" disabled={pending} onClick={() => void save()}>
            {deleting ? "Delete" : "Save"}
          </Button>
        </>
      }
    >
      {!deleting && (
        <>
          <Spelling label="Term" value={term} change={setTerm} errors={errors()} />
          <p className="text-small text-muted">
            Add up to {maxHeardAs} optional spellings. Each term or spelling can have 1 to 64
            characters and at most 4 words.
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
                label={`Remove spelling ${index + 1}`}
                icon={<X />}
                onClick={() => setHeardAs(heardAs.filter((_, i) => i !== index))}
              />
            </div>
          ))}
          <Button
            disabled={heardAs.length >= maxHeardAs}
            onClick={() => setHeardAs([...heardAs, ""])}
          >
            Add spelling
          </Button>
        </>
      )}
      {failure && (
        <p role="alert" className="text-error wrap-anywhere">
          <Revealed text={failure} />
        </p>
      )}
    </Dialog>
  );
}
