import { maxPromptNameLength, type SavedPrompt } from "@whaleshark/protocol";
import { useRef, useState } from "react";
import { cx, fieldLook } from "../ui/classes";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Input } from "../ui/Input";
import { nameFor, offerPrompt, savePrompt, useOfferedPrompt } from "./saved-prompts";

/** The prompt to change, or a new one without an `id`. */
export type EditedPrompt = Pick<SavedPrompt, "name" | "text"> & { id?: string };

export const newPrompt = (text: string): EditedPrompt => ({ name: nameFor(text), text });

export function PromptForm({ prompt, onDone }: { prompt: EditedPrompt; onDone: () => void }) {
  const [name, setName] = useState(prompt.name);
  const [text, setText] = useState(prompt.text);
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <form
      aria-label="Saved prompt"
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        const found = savePrompt({ name, text }, prompt.id);
        if (found) setProblem(found);
        else onDone();
      }}
    >
      <label className="flex flex-col gap-1 text-small">
        Name
        <Input
          autoFocus
          value={name}
          maxLength={maxPromptNameLength}
          autoComplete="off"
          onFocus={(event) => event.target.select()}
          onChange={(event) => {
            setName(event.target.value);
            setProblem(null);
          }}
        />
      </label>
      <label className="flex flex-col gap-1 text-small">
        Text
        <textarea
          value={text}
          rows={8}
          onChange={(event) => {
            setText(event.target.value);
            setProblem(null);
          }}
          className={cx("w-full resize-none px-3 py-2 text-ui", fieldLook)}
        />
      </label>
      {problem && (
        <p role="alert" className="text-small text-error">
          {problem}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button onClick={onDone}>Cancel</Button>
        <Button type="submit" variant="primary" disabled={!name.trim() || !text.trim()}>
          Save
        </Button>
      </div>
    </form>
  );
}

/** Asks for the name of a prompt that is made from a message. */
export function OfferedPrompt() {
  const offer = useOfferedPrompt();
  const opener = useRef<HTMLButtonElement>(null);
  const done = () => {
    opener.current = offer?.opener ?? null;
    offerPrompt(null);
  };
  return (
    <Dialog
      open={offer !== null}
      finalFocus={opener}
      onOpenChange={(open) => {
        if (!open) done();
      }}
      title="Save as prompt"
    >
      {offer && <PromptForm prompt={newPrompt(offer.text)} onDone={done} />}
    </Dialog>
  );
}
