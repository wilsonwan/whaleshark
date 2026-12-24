import { useId, useLayoutEffect, useRef, useState } from "react";
import { hubMcpPrefix, maxHubMcpName, type McpServer } from "@whaleshark/protocol";
import { useSource } from "../sessions";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { SegmentedControl } from "../ui/SegmentedControl";
import { Switch } from "../ui/Switch";
import { definition, origin } from "./definition";
import { HubSees, WhoMayUse } from "./OnHub";
import type { HubAdd, HubPlace } from "./place";
import { check, draft, type Draft } from "./draft";
import { Review, headerRules } from "./Review";
import type { Change } from "./source";
import { forgetUnfinishedServer, keepUnfinishedServer, unfinishedServer } from "./unfinished";

export function Editor({
  initial,
  old,
  place,
  send,
  busy,
}: {
  initial?: Draft;
  old?: McpServer;
  /** Given when a new server can also run on the hub. */
  place?: HubPlace;
  send: (action: Change | HubAdd) => void;
  busy: boolean;
}) {
  const source = useSource();
  const isBlankAtFirst = !initial && !old;
  const [d, set] = useState(
    () => initial ?? ((isBlankAtFirst && unfinishedServer(source)) || draft(old)),
  );
  const [errors, show] = useState<Record<string, string>>({});
  const [review, preview] = useState<ReturnType<typeof check>["review"]>();
  const back = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (review) back.current?.focus();
  }, [review]);
  const prefix = useId();
  const http = d.kind === "http";
  const [chosenPlace, choosePlace] = useState<"hub" | "here">();
  const [computers, chooseComputers] = useState<string[] | null>(null);
  const hub = (chosenPlace ?? (http ? "hub" : "here")) === "hub" ? place?.hub : undefined;
  const given = hub ? { ...d, enabled: true } : d;
  function edit(patch: Partial<Draft>) {
    const next = { ...d, ...patch };
    set(next);
    if (isBlankAtFirst) keepUnfinishedServer(source, next);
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
            <strong>Now</strong>
            <Review value={before} />
          </>
        )}
        <strong>{before ? "After saving" : "New server"}</strong>
        <Review value={review.next} hub={hub?.name} />
        {hub && place && (
          <>
            <HubSees hub={hub.name} isProgram={!http} />
            <p>
              {computers === null
                ? "Every computer that uses the hub can use it."
                : `Can use it: ${computers.map(place.nameOf).join(", ") || "no other computer"}.`}
            </p>
          </>
        )}
        <p>
          Everything shown here can be read by others who use this connection, so it must hold no
          keys. Saving does not run anything.
        </p>
        {old && (
          <p>
            Saved keys go to the program or address shown above. A key you removed from the list is
            deleted. A new address or client ID signs you out, and can delete the client secret.
          </p>
        )}
        {moved && (
          <p>
            The address leads to another server. Clear the saved secret headers of the old one
            first, even if they show as not set because their file is unreadable. Then start again.
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button ref={back} disabled={busy} onClick={() => preview(undefined)}>
            Back to edit
          </Button>
          <Button
            disabled={busy}
            variant="primary"
            onClick={() =>
              send(
                hub
                  ? { method: "hub.mcpAdd", params: { ...review.next, computers } }
                  : review.action,
              )
            }
          >
            Confirm and save
          </Button>
        </div>
      </>
    );
  }
  return (
    <>
      <p>
        Put no keys in these fields, because they are not kept secret. Add a secret one by its name,
        and enter its value after saving.
      </p>
      {field("name", "Server name", d.name, (name) => ({ name }))}
      {!initial && !hub && (
        <Switch
          label="Offer to every session"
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
      {place && (
        <div className="flex flex-col gap-2">
          <strong>Where it runs</strong>
          <SegmentedControl
            className="self-start"
            aria-label="Where it runs"
            options={[
              { value: "hub", label: "On the hub, for your computers" },
              { value: "here", label: `Only on ${place.computer.name}` },
            ]}
            value={hub ? "hub" : "here"}
            onValueChange={choosePlace}
          />
          {hub && (
            <>
              <HubSees hub={hub.name} isProgram={!http} />
              <p>Agents see it with {hubMcpPrefix} in front of its name.</p>
              <WhoMayUse members={place.members} value={computers} onChange={chooseComputers} />
            </>
          )}
        </div>
      )}
      {field("address", http ? "URL" : "Command", d.address, (address) => ({ address }))}
      {http ? (
        <>
          <details>
            <summary className="cursor-pointer">What headers can hold</summary>
            {headerRules}
          </details>
          <Switch
            label="Sign in with OAuth"
            checked={d.oauth}
            onCheckedChange={(oauth) => edit({ oauth, clientId: "" })}
          />
          {d.oauth &&
            field("clientId", "Client ID (optional)", d.clientId, (clientId) => ({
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
      <div className="flex flex-col gap-2">
        <Button
          variant="primary"
          onClick={() => {
            const { errors, review } = check(given, old);
            if (hub && d.name.length > maxHubMcpName)
              errors.name = `Use at most ${maxHubMcpName} characters on the hub.`;
            show(errors);
            preview(errors.name === undefined ? review : undefined);
          }}
        >
          Review
        </Button>
        {isBlankAtFirst && JSON.stringify(d) !== JSON.stringify(draft()) && (
          <Button
            onClick={() => {
              set(draft());
              show({});
              forgetUnfinishedServer(source);
            }}
          >
            Discard draft
          </Button>
        )}
      </div>
    </>
  );
}
