import { matchesShortcut } from "../commands";
import { GitPullRequest } from "lucide-react";
import { useEffect, useRef } from "react";
import { Button } from "../ui/Button";
import { Checkbox } from "../ui/Checkbox";
import { Dialog, DialogClose } from "../ui/Dialog";
import { Input } from "../ui/Input";
import { ActionButton } from "./ActionButton";
import { registerFocusTarget } from "./focus";
import { nothingToCommit } from "./model";
import { hasHiddenCharacters, plainText } from "./paths";
import { publishAvailability, publishPlan, validBase } from "./publish";
import type { PullRequestProps } from "./PullRequestSection";
import type { SuggestionState } from "./store";
import { cx, fieldLook } from "../ui/classes";

function SuggestionNotice({ suggestion }: { suggestion: SuggestionState | null }) {
  switch (suggestion?.kind) {
    case "unsupported":
      return <p>This agent cannot suggest pull request text.</p>;
    case "failed":
      return <p className="whitespace-pre-wrap wrap-anywhere text-error">{suggestion.message}</p>;
    case "ready":
      return (
        <>
          <p>Suggestion ready. Compared with {plainText(suggestion.value.base)}.</p>
          {(hasHiddenCharacters(suggestion.value.title) ||
            hasHiddenCharacters(suggestion.value.body)) && (
            <p>The suggested text contains hidden characters. They have been kept unchanged.</p>
          )}
          {!suggestion.value.generated && <p>The agent did not write this suggestion.</p>}
          {suggestion.value.cut && <p>The suggestion uses only part of the input.</p>}
        </>
      );
    default:
      return null;
  }
}

const area = cx(fieldLook, "block w-full resize-y px-3 py-2 text-small");

export function PublishForm({ store, snapshot, repository, moment }: PullRequestProps) {
  const title = useRef<HTMLInputElement>(null);
  useEffect(() => {
    return registerFocusTarget("publish", () => title.current);
  }, []);
  const { form, publishFailure, suggestion } = snapshot;
  if (!form) return null;
  const busy = snapshot.running === "publish";
  const waiting = suggestion?.kind === "waiting";
  const placeholder = waiting ? "Writing a title and description…" : undefined;
  const disabled = busy || waiting || !moment.connected || !validBase(form.base);
  const needsConfirmation = form.edits.title || form.edits.body;
  const writeAgain = (
    <Button
      disabled={disabled}
      focusableWhenDisabled
      onClick={needsConfirmation ? undefined : () => void store.generate()}
    >
      Write again
    </Button>
  );
  const availability = publishAvailability(repository, moment, snapshot, form);
  const count = Array.from(form.title.trim()).length;
  return (
    <form
      aria-label="Publish pull request"
      className="flex flex-col gap-2 px-3 py-2 text-small"
      onSubmit={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        if (
          event.defaultPrevented ||
          !matchesShortcut(event, "Ctrl+Enter") ||
          !event.currentTarget.contains(event.target as Node) ||
          event.nativeEvent.isComposing ||
          event.keyCode === 229
        )
          return;
        event.preventDefault();
        if (!event.repeat && availability.enabled) void store.publish();
      }}
    >
      {form.reused && (
        <p role="status">
          #{form.reused} was already open. Copy your title and description into GitHub to apply
          them.
        </p>
      )}
      <label>
        Title{" "}
        {count > 200 ? (
          <span aria-hidden className="float-right">
            {count}/256
          </span>
        ) : null}
        <Input
          ref={title}
          required
          readOnly={busy}
          placeholder={placeholder}
          value={form.title}
          onChange={(e) => store.editPublish({ title: e.target.value })}
        />
      </label>
      <label>
        Description
        <textarea
          className={area}
          rows={5}
          readOnly={busy}
          placeholder={placeholder}
          value={form.body}
          onChange={(e) => store.editPublish({ body: e.target.value })}
        />
      </label>
      <div aria-live="polite" className="wrap-anywhere text-muted">
        <SuggestionNotice suggestion={suggestion} />
      </div>
      {suggestion?.kind !== "unsupported" &&
        (needsConfirmation ? (
          <Dialog
            trigger={writeAgain}
            title="Replace your edits?"
            description="A new suggestion will replace your edits to the title or description. It will keep any commit message you typed."
            footer={
              <>
                <DialogClose>
                  <Button>Cancel</Button>
                </DialogClose>
                <DialogClose>
                  <Button disabled={disabled} onClick={() => void store.generate(form.edits)}>
                    Replace
                  </Button>
                </DialogClose>
              </>
            }
          />
        ) : (
          writeAgain
        ))}
      <label>
        Base
        <Input
          mono
          placeholder={form.fallback ? plainText(form.fallback) : "Choose a base branch"}
          readOnly={busy}
          value={form.base}
          onChange={(e) => store.editPublish({ base: e.target.value })}
        />
      </label>
      <Checkbox
        label="Open as draft"
        disabled={busy}
        checked={form.draft}
        onCheckedChange={(draft) => store.editPublish({ draft })}
      />
      <p className="wrap-anywhere text-muted">
        {publishPlan(repository, form.base || form.fallback || "")}
      </p>
      {nothingToCommit(repository) ? null : (
        <label>
          Commit message
          <textarea
            className={area}
            rows={3}
            required
            readOnly={busy}
            value={form.message}
            onChange={(e) => store.editPublish({ message: e.target.value })}
          />
        </label>
      )}
      <div className="flex gap-2">
        <ActionButton
          label={busy ? "Publishing…" : "Publish"}
          tooltip="Publish the pull request"
          availability={availability}
          busy={busy}
          variant="primary"
          icon={<GitPullRequest />}
          onClick={() => void store.publish()}
        />
        <Button disabled={busy} onClick={store.cancelPublish}>
          Cancel
        </Button>
      </div>
      <div aria-live="polite">
        {publishFailure ? (
          <p key={publishFailure.id} className="whitespace-pre-wrap wrap-anywhere text-error">
            {publishFailure.text}
          </p>
        ) : null}
      </div>
    </form>
  );
}
