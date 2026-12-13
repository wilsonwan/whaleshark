import { useId, useLayoutEffect, useRef, useState } from "react";
import type { McpServer } from "@whaleshark/protocol";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { SegmentedControl } from "../ui/SegmentedControl";
import { Switch } from "../ui/Switch";
import { definition, origin } from "./definition";
import { check, draft, type Draft } from "./draft";
import { Review, headerRules } from "./Review";
import type { Change } from "./source";

export function Editor({
  initial,
  old,
  send,
  busy,
}: {
  initial?: Draft;
  old?: McpServer;
  send: (action: Change) => void;
  busy: boolean;
}) {
  const [d, set] = useState(() => initial ?? draft(old));
  const [errors, show] = useState<Record<string, string>>({});
  const [review, preview] = useState<ReturnType<typeof check>["review"]>();
  const back = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (review) back.current?.focus();
  }, [review]);
  const prefix = useId();
  const http = d.kind === "http";
  function edit(patch: Partial<Draft>) {
    set({ ...d, ...patch });
    show({});
    preview(undefined);
  }
  function field(
    key: string,
    label: string,
    value: string,
    patch: (next: string) => Partial<Draft>,
  ) {
    const problem = errors[key];
    const id = prefix + key;
    return (
      <label className="flex min-w-0 flex-1 flex-col gap-1">
        {label}
        <Input
          mono
          value={value}
          aria-label={label}
          aria-invalid={!!problem}
          aria-describedby={problem ? id : undefined}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => edit(patch(e.target.value))}
          onDrop={(e) => e.preventDefault()}
          onPaste={(e) => {
            e.preventDefault();
            const input = e.currentTarget;
            const text = e.clipboardData.getData("text/plain");
            const next =
              value.slice(0, input.selectionStart ?? 0) +
              text +
              value.slice(input.selectionEnd ?? value.length);
            const change = patch(next);
            const issues = check({ ...d, ...change }, old).errors;
            const error = issues[key] ?? issues.size ?? issues.fields;
            if (error || /[\r\n]/.test(text)) show({ [key]: error ?? "Paste one line only." });
            else edit(change);
          }}
        />
        {problem && (
          <span role="alert" id={id} className="text-error">
            {problem}
          </span>
        )}
      </label>
    );
  }
  const before = old && definition(old);
  if (review) {
    const t = review.next.transport;
    const previous = before?.transport;
    const moved =
      t.kind === "http" && previous?.kind === "http" && origin(t.url) !== origin(previous.url);
    return (
      <>
        {before && (
          <>
            <strong>Current definition</strong>
            <Review value={before} />
          </>
        )}
        <strong>{before ? "Proposed definition" : "New server"}</strong>
        <Review value={review.next} />
        <p>
          Plain values, arguments and URLs are visible. They must contain no secrets. Saving does
          not run a command here.
        </p>
        {old && (
          <p>
            Retained credentials go to the displayed program or destination. Removing a declaration
            can delete its saved credential. Changes to URL, authentication, client ID or client
            secret end sign-in. Changing destination or client can also remove the manual secret.
          </p>
        )}
        {moved && (
          <p>
            Clear retained secret headers separately on the old server before changing origin, even
            if an unreadable file shows as unset. Then start over from the current row.
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button ref={back} disabled={busy} onClick={() => preview(undefined)}>
            Back to edit
          </Button>
          <Button disabled={busy} variant="primary" onClick={() => send(review.action)}>
            Confirm and save
          </Button>
        </div>
      </>
    );
  }
  return (
    <>
      <p>
        Plain fields, arguments and URLs are visible. Keep secrets out of them. Declare credential
        names here and set their values after saving.
      </p>
      {field("name", "Server name", d.name, (name) => ({ name }))}
      {!initial && (
        <Switch
          label="Offer by default"
          checked={d.enabled}
          onCheckedChange={(enabled) => edit({ enabled })}
        />
      )}
      <SegmentedControl
        aria-label="Transport"
        options={[
          { value: "command", label: "Command" },
          { value: "http", label: "HTTP" },
        ]}
        value={d.kind}
        onValueChange={(kind) => {
          if (kind !== d.kind) edit({ ...draft(), kind, name: d.name, enabled: d.enabled });
        }}
      />
      {field("address", http ? "URL" : "Command", d.address, (address) => ({ address }))}
      {http ? (
        <>
          <p>{headerRules}</p>
          <Switch
            label="Use OAuth"
            checked={d.oauth}
            onCheckedChange={(oauth) => edit({ oauth, clientId: "" })}
          />
          {d.oauth &&
            field("clientId", "Manual client ID (optional)", d.clientId, (clientId) => ({
              clientId,
            }))}
        </>
      ) : (
        <>
          {d.args.map((arg, i) => (
            <div key={i} className="flex items-end gap-2">
              {field("arg" + i, "Argument " + (i + 1), arg, (value) => ({
                args: d.args.with(i, value),
              }))}
              <Button
                aria-label={"Remove argument " + (i + 1)}
                onClick={() => edit({ args: d.args.filter((_, j) => i !== j) })}
              >
                Remove
              </Button>
            </div>
          ))}
          <Button disabled={d.args.length >= 64} onClick={() => edit({ args: [...d.args, ""] })}>
            Add argument
          </Button>
        </>
      )}
      {d.fields.map((pair, i) => {
        const title = (http ? "Header " : "Variable ") + (i + 1);
        const secret = pair.value === null;
        const authorization = http && pair.name.toLowerCase() === "authorization";
        return (
          <div key={i} className="flex flex-wrap items-end gap-2">
            {field("key" + i, title + " name", pair.name, (name) => ({
              fields: d.fields.with(i, {
                name,
                value: http && name.toLowerCase() === "authorization" ? null : pair.value,
              }),
            }))}
            {pair.value !== null &&
              field("value" + i, title + " value", pair.value, (value) => ({
                fields: d.fields.with(i, { ...pair, value }),
              }))}
            <Switch
              aria-label={title + " secret"}
              label="Secret"
              checked={secret}
              disabled={authorization}
              onCheckedChange={(yes) =>
                edit({ fields: d.fields.with(i, { name: pair.name, value: yes ? null : "" }) })
              }
            />
            <Button
              aria-label={"Remove " + title}
              onClick={() => edit({ fields: d.fields.filter((_, j) => i !== j) })}
            >
              Remove
            </Button>
          </div>
        );
      })}
      <div className="flex gap-2">
        {[false, true].map((secret) => (
          <Button
            key={String(secret)}
            disabled={
              d.fields.filter((f) => (f.value === null) === secret).length >=
              (http ? (secret ? 16 : 32) : secret ? 32 : 64)
            }
            onClick={() => edit({ fields: [...d.fields, { name: "", value: secret ? null : "" }] })}
          >
            Add {secret ? "secret " : ""}
            {http ? "header" : "variable"}
          </Button>
        ))}
      </div>
      {["fields", "args", "size", "change"].map(
        (key) =>
          errors[key] && (
            <p key={key} role="alert">
              {errors[key]}
            </p>
          ),
      )}
      <Button
        variant="primary"
        onClick={() => {
          const result = check(d, old);
          show(result.errors);
          preview(result.review);
        }}
      >
        Review definition
      </Button>
    </>
  );
}
