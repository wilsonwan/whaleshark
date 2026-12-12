import { GitPullRequest } from "lucide-react";
import { useEffect, useRef } from "react";
import { Button } from "../ui/Button";
import { Checkbox } from "../ui/Checkbox";
import { Input } from "../ui/Input";
import { ActionButton } from "./ActionButton";
import { registerFocusTarget } from "./focus";
import { isClean } from "./model";
import { publishAvailability, publishPlan } from "./publish";
import type { PullRequestProps } from "./PullRequestSection";

const area =
  "block w-full resize-y rounded-md border border-line bg-elevated px-2 py-1 text-small focus:border-line-strong";

export function PublishForm({ store, snapshot, repository, moment }: PullRequestProps) {
  const title = useRef<HTMLInputElement>(null);
  useEffect(() => {
    title.current?.focus();
    return registerFocusTarget("publish", () => title.current);
  }, []);
  const { form, publishFailure } = snapshot;
  if (!form) return null;
  const busy = snapshot.running === "publish";
  const availability = publishAvailability(repository, moment, snapshot, form);
  const count = Array.from(form.title.trim()).length;
  return (
    <form
      aria-label="Publish pull request"
      className="flex flex-col gap-2 px-3 py-2 text-small"
      onSubmit={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        if (
          event.key !== "Enter" ||
          !event.ctrlKey ||
          event.shiftKey ||
          event.altKey ||
          event.nativeEvent.isComposing ||
          event.keyCode === 229
        )
          return;
        event.preventDefault();
        if (!event.repeat && availability.enabled) void store.publish();
      }}
    >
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
          value={form.body}
          onChange={(e) => store.editPublish({ body: e.target.value })}
        />
      </label>
      <label>
        Base
        <Input
          mono
          placeholder="The repository's default branch"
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
      <p className="wrap-anywhere text-muted">{publishPlan(repository, form.base)}</p>
      {isClean(repository) ? null : (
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
