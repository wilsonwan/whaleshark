import type { SavedPrompt } from "@whaleshark/protocol";
import { Pencil, Plus, X } from "lucide-react";
import { useRef, useState, type RefObject } from "react";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { IconButton } from "../ui/IconButton";
import { Revealed } from "../ui/Revealed";
import { newPrompt, PromptForm, type EditedPrompt } from "./PromptForm";
import { inOrder, removePrompt, restorePrompt, useSavedPrompts } from "./saved-prompts";
import { RemovedRow } from "./WaitingRow";

export function SavedPrompts({
  open,
  onOpenChange,
  text,
  onPick,
  box,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** What stands in the message box, which a new prompt begins with. */
  text: string;
  /** Called with the text of the prompt that was chosen. */
  onPick: (text: string) => void;
  box: RefObject<HTMLElement | null>;
}) {
  const [edited, setEdited] = useState<EditedPrompt | null>(null);
  const change = (next: boolean) => {
    if (!next) setEdited(null);
    onOpenChange(next);
  };
  return (
    <Dialog
      open={open}
      onOpenChange={change}
      title={edited ? (edited.id ? "Change prompt" : "New prompt") : "Saved prompts"}
      finalFocus={box}
    >
      {edited ? (
        <PromptForm key={edited.id} prompt={edited} onDone={() => setEdited(null)} />
      ) : (
        <PromptList
          text={text}
          onEdit={setEdited}
          onPick={(prompt) => {
            change(false);
            onPick(prompt.text);
          }}
        />
      )}
    </Dialog>
  );
}

function PromptList({
  text,
  onEdit,
  onPick,
}: {
  text: string;
  onEdit: (prompt: EditedPrompt) => void;
  onPick: (prompt: SavedPrompt) => void;
}) {
  const prompts = useSavedPrompts();
  const [removed, setRemoved] = useState<readonly SavedPrompt[]>([]);
  const add = useRef<HTMLButtonElement>(null);
  const isRemoved = ({ id }: SavedPrompt) => removed.some((prompt) => prompt.id === id);
  const drop = (prompt: SavedPrompt) =>
    setRemoved((all) => all.filter(({ id }) => id !== prompt.id));
  const rows = inOrder([...prompts.filter((prompt) => !isRemoved(prompt)), ...removed]);
  return (
    <div className="flex min-h-0 flex-col gap-2">
      {rows.length > 0 && (
        <ul aria-label="Saved prompts" className="-mx-2 flex max-h-96 flex-col overflow-y-auto">
          {rows.map((prompt) =>
            isRemoved(prompt) ? (
              <RemovedRow
                key={`removed ${prompt.id}`}
                className="px-2"
                onUndo={() => {
                  restorePrompt(prompt);
                  drop(prompt);
                  add.current?.focus();
                }}
                onEnd={() => drop(prompt)}
              />
            ) : (
              <li
                key={prompt.id}
                className="group flex shrink-0 items-center gap-1 rounded-row pr-1 hover:bg-hover"
              >
                <button
                  type="button"
                  className="flex min-w-0 flex-1 flex-col rounded-row px-2 py-1.5 text-left"
                  onClick={() => onPick(prompt)}
                >
                  <span className="w-full truncate text-ui text-primary">
                    <Revealed text={prompt.name} />
                  </span>
                  <span className="w-full truncate text-small text-muted">
                    <Revealed text={prompt.text.trim().replace(/\s+/gu, " ").slice(0, 200)} />
                  </span>
                </button>
                <IconButton
                  label={`Change ${prompt.name}`}
                  icon={<Pencil />}
                  onClick={() => onEdit(prompt)}
                />
                <IconButton
                  label={`Remove ${prompt.name}`}
                  icon={<X />}
                  onClick={() => {
                    setRemoved((all) => [...all, prompt]);
                    removePrompt(prompt.id);
                    add.current?.focus();
                  }}
                />
              </li>
            ),
          )}
        </ul>
      )}
      <Button
        ref={add}
        variant="quiet"
        className="-ml-4 self-start"
        icon={<Plus />}
        onClick={() => onEdit(newPrompt(text))}
      >
        {text.trim() ? "Save the text in the box" : "New prompt"}
      </Button>
    </div>
  );
}
