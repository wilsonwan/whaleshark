import {
  customAcpFeature,
  type AcpChange,
  type AcpEntry,
  type AcpResult,
} from "@whaleshark/protocol";
import { Bot } from "lucide-react";
import { useEffect, useState } from "react";
import { listAgents, useModelList } from "../new-session";
import { hasFeature, ready, useSource, type Agent, type SessionSource } from "../sessions";
import type { SettingsTarget } from "../settings";
import { Button } from "../ui/Button";
import { ConfirmRemoval, Dialog } from "../ui/Dialog";
import { Input } from "../ui/Input";
import { Select } from "../ui/Select";
import { leaveAgent } from "./open";

export function AddAgent({ computers }: { computers: SettingsTarget[] }) {
  const [open, setOpen] = useState(false);
  const [machine, choose] = useState<string>();
  const supported = computers.filter(
    (c) => ready(c.connection) && hasFeature(c.connection, customAcpFeature),
  );
  const selected = (open ? computers : supported).find((c) => c.machine === machine);
  if (open && !selected) setOpen(false);
  const target = selected ?? supported[0];
  if (!target) return null;
  const available = supported.includes(target);
  return (
    <Dialog
      title="Add agent"
      open={open}
      onOpenChange={(next) => {
        if (next) choose(target.machine!);
        setOpen(next);
      }}
      trigger={
        <Button className="mb-5 w-full" variant="quiet">
          Add agent
        </Button>
      }
    >
      {!available && <p>Reconnect to {target.name} to add an agent.</p>}
      {available && supported.length > 1 && (
        <Select
          aria-label="Computer"
          items={supported.map((c) => ({ value: c.machine!, label: c.name }))}
          value={target.machine}
          onValueChange={choose}
        />
      )}
      {open && (
        <Registry
          key={target.machine}
          source={target.source}
          computer={target.name}
          available={available}
          close={() => setOpen(false)}
        />
      )}
    </Dialog>
  );
}

type Add = Extract<AcpChange, { action: "add" | "install" }>;
function display({ command, args }: Pick<Add, "command" | "args">) {
  return [command, ...args]
    .map((arg) => (/^[\w./@:=+-]+$/u.test(arg) ? arg : JSON.stringify(arg)))
    .join(" ");
}

function Registry({
  source,
  computer,
  available,
  close,
}: {
  source: SessionSource;
  computer: string;
  available: boolean;
  close: () => void;
}) {
  const [list, setList] = useState<AcpResult>();
  const [search, filter] = useState("");
  const [choice, select] = useState<Add>();
  const [error, fail] = useState("");
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState("");
  const [command, setCommand] = useState("");
  const [args, setArgs] = useState("");
  const [variables, setVariables] = useState("");
  useEffect(() => {
    let active = true;
    void source.changeAcp({ action: "registry" }).then((result) => {
      if (active) setList(result.ok ? result.value : { cached: true });
    });
    return () => {
      active = false;
    };
  }, [source]);
  async function save(change: Add) {
    setBusy(true);
    fail("");
    const result = await source.changeAcp(change);
    setBusy(false);
    if (!result.ok) return fail(result.failure.message);
    listAgents(source, true, true);
    close();
  }
  function own() {
    const env: Record<string, string> = {};
    for (const line of variables.split("\n").filter(Boolean)) {
      const index = line.indexOf("=");
      const key = line.slice(0, index);
      if (
        key === "__proto__" ||
        index < 1 ||
        !/^[_a-zA-Z][_a-zA-Z0-9]*$/.test(key) ||
        Object.hasOwn(env, key)
      )
        return fail("Use a different name for each variable and write NAME=value.");
      if (line.length - index < 5) return fail("Each secret needs at least four characters.");
      env[key] = line.slice(index + 1);
    }
    fail("");
    select({
      action: "add",
      name: name.trim(),
      command: command.trim(),
      args: args ? args.split("\n") : [],
      env,
    });
  }
  const entries = list?.entries?.filter((entry) =>
    (entry.name + " " + entry.description).toLowerCase().includes(search.trim().toLowerCase()),
  );
  const entry =
    choice?.action === "install"
      ? list?.entries?.find((item) => item.key === choice.key)
      : undefined;
  const updating = choice?.action === "install" && choice.update;
  if (choice)
    return (
      <>
        <p>
          {updating ? "Update" : "Add"} {choice.action === "add" ? choice.name : entry?.name}? It
          runs as you on {computer}.
        </p>
        <code className="rounded-row bg-control p-3 whitespace-pre-wrap wrap-anywhere">
          {display(choice)}
        </code>
        {choice.action === "add" &&
          Object.keys(choice.env).map((key) => (
            <code key={key} className="wrap-anywhere">
              {key}
            </code>
          ))}
        {choice.action === "install" &&
          Object.entries(choice.defaults ?? {}).map(([name, value]) => (
            <code className="wrap-anywhere" key={name}>
              {name}={value}
            </code>
          ))}
        {error && <p role="alert">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button
            disabled={busy}
            onClick={() => {
              select(undefined);
              fail("");
            }}
          >
            Back
          </Button>
          <Button variant="primary" disabled={busy || !available} onClick={() => void save(choice)}>
            {updating ? (busy ? "Updating…" : "Update") : busy ? "Adding…" : "Add"}
          </Button>
        </div>
      </>
    );
  function pick(entry: AcpEntry) {
    const { command, args, key, version, defaults, update } = entry;
    select({ action: "install", command, args, key, version, defaults, update });
  }
  return (
    <>
      <Input
        aria-label="Search agents"
        placeholder="Search agents"
        value={search}
        onChange={(e) => filter(e.target.value)}
      />
      {!list ? (
        <p role="status">Loading agents…</p>
      ) : (
        list.cached && (
          <p className="text-muted">
            {list.entries?.length ? "Showing the saved list." : "The list is unavailable."}
          </p>
        )
      )}
      <div className="max-h-72 shrink-0 overflow-y-auto">
        {entries?.map((entry) => (
          <button
            type="button"
            key={entry.key}
            disabled={!available || busy || entry.missing}
            onClick={() => pick(entry)}
            className="flex w-full items-center gap-3 rounded-row p-2 text-left hover:bg-hover disabled:text-muted"
          >
            <Bot className="size-5" />
            <span className="min-w-0 flex-1">
              {entry.name}
              <span className="block truncate text-small text-muted">{entry.description}</span>
            </span>
            {entry.missing ? (
              <span>
                {entry.command} is missing on {computer}.
              </span>
            ) : entry.update ? (
              <span>Update to {entry.version}</span>
            ) : null}
          </button>
        ))}
        {list?.entries?.length !== 0 && entries?.length === 0 && <p>No matches</p>}
      </div>
      <details className="border-t border-line pt-3">
        <summary className="cursor-pointer">Use your own command</summary>
        <div className="mt-3 flex flex-col gap-2">
          <label>
            Name
            <Input value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label>
            Command
            <Input mono value={command} onChange={(e) => setCommand(e.target.value)} />
          </label>
          <label>
            Arguments
            <textarea
              className="block w-full rounded-row bg-control p-2 font-code"
              placeholder="One argument per line"
              value={args}
              onChange={(e) => setArgs(e.target.value)}
            />
          </label>
          <label>
            Environment variables
            <textarea
              className="block w-full rounded-row bg-control p-2 font-code"
              spellCheck={false}
              autoComplete="off"
              placeholder="NAME=value, one per line"
              value={variables}
              onChange={(e) => setVariables(e.target.value)}
            />
          </label>
          <Button disabled={!available || !name.trim() || !command.trim() || busy} onClick={own}>
            Continue
          </Button>
        </div>
      </details>
      {error && <p role="alert">{error}</p>}
    </>
  );
}

export function CustomActions({ agent }: { agent: Agent }) {
  const source = useSource();
  const [error, fail] = useState("");
  const [busy, setBusy] = useState(false);
  const { list } = useModelList(source, agent.id, false);
  if (!agent.acp) return null;
  async function change(method?: string) {
    setBusy(true);
    const id = agent.id;
    const result = await source.changeAcp(
      method ? { action: "signIn", id, method } : { action: "remove", id },
    );
    setBusy(false);
    if (!result.ok) return fail(result.failure.message);
    fail("");
    listAgents(source, true, true);
    if (!method) leaveAgent();
  }
  return (
    <div className="flex flex-wrap gap-2">
      {list.inspection?.failure && <p role="alert">{list.inspection?.failure}</p>}
      {agent.acp.program && (
        <div className="flex w-full flex-col gap-1 wrap-anywhere">
          <code className="whitespace-pre-wrap">{display(agent.acp.program)}</code>
          {agent.acp.program.variables.map((name) => (
            <code key={name}>{name}</code>
          ))}
        </div>
      )}
      {agent.state === "signed-out" &&
        agent.acp.auth.map((method) => (
          <Button key={method.id} disabled={busy} onClick={() => void change(method.id)}>
            {/^(?:sign\s*in|log\s*in|authenticate|connect|continue|use|open|authorize)\b/iu.test(
              method.name.trim(),
            )
              ? method.name
              : "Sign in with " + method.name}
          </Button>
        ))}
      <ConfirmRemoval
        key={agent.id}
        trigger={
          <Button variant="quiet" disabled={busy}>
            Remove
          </Button>
        }
        title={`Remove ${agent.name}?`}
        action="Remove agent"
        onConfirm={() => void change()}
      >
        <p>
          Its command, its variables and your settings for it are removed from this computer. Its
          program and your conversations stay. You can add it again.
        </p>
      </ConfirmRemoval>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
