import {
  customAcpFeature,
  acpDownloadsFeature,
  acpCommand,
  setupEvents,
  type Result,
  type AcpChange,
  type AcpEntry,
  type AcpResult,
} from "@whaleshark/protocol";
import { Bot } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";
import { listAgents, refreshAgents, useModelList } from "../new-session";
import {
  connectionId,
  hasFeature,
  ready,
  useConnection,
  useSource,
  type Agent,
  type SessionSource,
} from "../sessions";
import type { SettingsTarget } from "../settings";
import { Button } from "../ui/Button";
import { ConfirmRemoval, Dialog } from "../ui/Dialog";
import { Input } from "../ui/Input";
import { Select } from "../ui/Select";
import { useProgram } from "./ProgramFields";
import type { Selection } from "./SetupDialog";
import type { Setups } from "./runs";
import { leaveAgent, openAgentSettings } from "./open";

export function AddAgent({ computers }: { computers: SettingsTarget[] }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [machine, choose] = useState<string>();
  const supported = computers.filter(
    (c) => ready(c.connection) && hasFeature(c.connection, customAcpFeature),
  );
  const selected = (open ? computers : supported).find((c) => c.machine === machine);
  if (open && !selected) {
    setOpen(false);
    setBusy(false);
  }
  const target = selected ?? supported[0];
  if (!target) return null;
  const available = supported.includes(target);
  return (
    <Dialog
      title="Add agent"
      open={open}
      onOpenChange={(next) => {
        if (busy) return;
        if (next) choose(target.machine!);
        setOpen(next);
      }}
      trigger={<Button className="mb-5 self-start">Add agent</Button>}
    >
      {!available && <p>Reconnect to {target.name} to add an agent.</p>}
      {available && !busy && supported.length > 1 && (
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
          connection={available ? connectionId(target.connection) : null}
          downloads={hasFeature(target.connection, acpDownloadsFeature)}
          busy={busy}
          setBusy={setBusy}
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

function Links({ entry }: { entry: AcpEntry }) {
  return (
    (entry.docs || entry.source) && (
      <div className="flex gap-3 text-small underline">
        {entry.docs && (
          <a href={entry.docs} target="_blank" rel="noreferrer">
            Documentation
          </a>
        )}
        {entry.source && (
          <a href={entry.source} target="_blank" rel="noreferrer">
            Source
          </a>
        )}
      </div>
    )
  );
}

function Registry({
  source,
  computer,
  connection,
  downloads,
  busy,
  setBusy,
  close,
}: {
  source: SessionSource;
  computer: string;
  connection: number | null;
  downloads: boolean;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  close: () => void;
}) {
  const available = connection !== null;
  const [registry, setRegistry] = useState<AcpResult & { connection: number }>();
  const list = registry?.connection === connection ? registry : undefined;
  const [search, filter] = useState("");
  const [choice, select] = useState<Add>();
  const [error, fail] = useState("");
  const [attempt, pending] = useState<string>();
  const [checking, check] = useState(false);
  const [cancelling, cancel] = useState(false);
  const [name, setName] = useState("");
  const program = useProgram();
  const [variables, setVariables] = useState("");
  const entry =
    choice?.action === "install"
      ? registry?.entries?.find((item) => item.key === choice.key)
      : undefined;
  const checkChoice = useEffectEvent((next: AcpResult) => {
    if (!entry) return;
    const fresh = next.entries?.find((item) => item.key === entry.key);
    if (JSON.stringify(fresh) !== JSON.stringify(entry)) select(undefined);
  });
  useEffect(() => {
    if (connection === null) return;
    let active = true;
    void source.changeAcp({ action: "registry" }).then((result) => {
      if (!active) return;
      const next = result.ok ? result.value : { cached: true };
      checkChoice(next);
      setRegistry({ ...next, connection });
    });
    return () => {
      active = false;
    };
  }, [source, connection]);
  const canSave =
    choice?.action === "install" ? !!list && !!entry && (!entry.download || downloads) : available;
  async function save(change: Add) {
    if (busy || !canSave) return;
    setBusy(true);
    fail("");
    const requestId = entry?.download ? crypto.randomUUID() : undefined;
    pending(requestId);
    cancel(false);
    check(false);
    const stop =
      requestId &&
      source.subscribeSetup((event) => {
        if (
          event.name === "agents.setupOutput" &&
          setupEvents["agents.setupOutput"].data.safeParse(event.data).data?.run === requestId
        )
          check(true);
      });
    const result = await source.changeAcp(
      requestId && entry
        ? {
            action: "download",
            key: entry.key,
            version: entry.version,
            update: entry.update,
            requestId,
          }
        : change,
    );
    if (stop) stop();
    pending(undefined);
    if (result.ok) await refreshAgents(source);
    setBusy(false);
    if (!result.ok) return fail(result.failure.message);
    close();
    if (downloads && result.value.id && ready(source.getConnection()))
      openAgentSettings(result.value.id, source.machineId);
  }
  async function cancelDownload(requestId: string) {
    cancel(true);
    const result = await source.changeAcp({ action: "cancelDownload", requestId });
    if (!result.ok) {
      fail(result.failure.message);
      cancel(false);
    }
  }
  const validName = acpCommand.shape.name.safeParse(name.trim()).success;
  function own() {
    fail("");
    const local = program.validate();
    if (!validName || !local) return;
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
    if (Object.keys(env).length > 32) return fail("Enter up to 32 variables.");
    select({
      action: "add",
      name: name.trim(),
      ...local,
      env,
    });
  }
  const entries = list?.entries?.filter(
    (entry) =>
      (!entry.download || downloads) &&
      (entry.name + " " + entry.key + " " + entry.description)
        .toLowerCase()
        .includes(search.trim().toLowerCase()),
  );
  const updating = choice?.action === "install" && choice.update;
  if (choice)
    return (
      <>
        <p>
          {updating ? "Update" : entry?.download ? "Install" : "Add"}{" "}
          {choice.action === "add" ? choice.name : entry?.name}? It runs as you on {computer}.
        </p>
        {entry && (
          <>
            <p>
              Version {entry.version}
              {entry.download?.bytes !== undefined &&
                " · " + entry.download.bytes.toLocaleString() + " bytes"}
            </p>
            <Links entry={entry} />
          </>
        )}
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
              {name}
              {!/(?:token|secret|pass|key|auth|credential|private|cookie|bearer)/i.test(name) &&
                "=" + value}
            </code>
          ))}
        {error && <p role="alert">{error}</p>}
        {attempt && (
          <div className="flex items-center justify-between">
            <p role="status">
              {cancelling ? "Cancelling…" : checking ? "Checking…" : "Downloading…"}
            </p>
            <Button
              disabled={cancelling || !available}
              onClick={() => void cancelDownload(attempt)}
            >
              Cancel
            </Button>
          </div>
        )}
        {!attempt && (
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
            <Button variant="primary" disabled={busy || !canSave} onClick={() => void save(choice)}>
              {updating
                ? busy
                  ? "Updating…"
                  : "Update"
                : busy
                  ? "Adding…"
                  : entry?.download
                    ? "Install"
                    : "Add"}
            </Button>
          </div>
        )}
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
      {entries && (!list?.cached || list.entries?.length !== 0) && (
        <p role="status">
          {entries.length} {entries.length === 1 ? "match" : "matches"}
          {!entries.length && ". Shorten or clear your search."}
        </p>
      )}
      <div className="max-h-72 shrink-0 overflow-y-auto">
        {entries?.map((entry) => (
          <div key={entry.key}>
            <button
              type="button"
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
            <Links entry={entry} />
          </div>
        ))}
      </div>
      <details className="border-t border-line pt-3">
        <summary className="cursor-pointer">Use your own command</summary>
        <div className="mt-3 flex flex-col gap-2">
          <label>
            Name
            <Input value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          {program.checked && !validName && (
            <p role="alert">Enter a name of up to 128 characters.</p>
          )}
          {program.fields}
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
          <Button disabled={!available || busy} onClick={own}>
            Continue
          </Button>
        </div>
      </details>
      {error && <p role="alert">{error}</p>}
    </>
  );
}

export function CustomActions({
  agent,
  setups,
  select,
}: {
  agent: Agent;
  setups: Setups;
  select: (next: Selection) => void;
}) {
  const source = useSource();
  const [error, fail] = useState("");
  const [busy, setBusy] = useState(false);
  const { list } = useModelList(source, agent.id, false);
  const connection = useConnection();
  const [editing, edit] = useState(false);
  const local = useProgram();
  const registry =
    hasFeature(connection, customAcpFeature) &&
    hasFeature(connection, acpDownloadsFeature) &&
    agent.acp?.registry;
  type Method = Result<"agents.acpOffers">["auth"][number];
  const [methods, setMethods] = useState<Method[]>([]);
  const [selected, choose] = useState<Method>();
  const supported =
    source.getConnection().source === "server" && hasFeature(source.getConnection(), "acp-offers");
  useEffect(() => {
    if (!supported || !agent.acp) return;
    let current = true;
    void source.acpOffers({ agent: agent.id }).then((reply) => {
      if (!current) return;
      if (reply.ok) setMethods(reply.value.auth);
      else fail(reply.failure.message);
    });
    return () => {
      current = false;
    };
  }, [supported, agent.id, agent.acp, source]);
  if (!agent.acp) return null;
  async function switchTo(program: Extract<AcpChange, { action: "setProgram" }>["program"]) {
    if (busy || !registry) return;
    setBusy(true);
    fail("");
    const result = await source.changeAcp({ action: "setProgram", id: agent.id, program });
    if (result.ok) {
      await refreshAgents(source);
      edit(false);
    } else fail(result.failure.message);
    setBusy(false);
  }
  async function begin(method: Method, form: FormData) {
    setBusy(true);
    fail("");
    if (method.kind === "environment") {
      for (const name of method.variables ?? []) {
        const value = form.get(name);
        if (typeof value !== "string") {
          setBusy(false);
          return fail("Enter " + name + ".");
        }
        const reply = await source.setAgentSecret(agent.id, name, value);
        if (!reply.ok) {
          fail(reply.failure.message);
          setBusy(false);
          return;
        }
      }
      const reply = await source.listModels(agent.id, "now");
      if (!reply.ok) fail(reply.failure.message);
      listAgents(source, true, true);
    } else {
      const reply = await setups.start({ agent: agent.id, action: "signIn", acpMethod: method.id });
      if (reply?.ok) select({ agent, action: "signIn", run: reply.value, acpMethod: method });
      else if (reply) fail(reply.failure.message);
    }
    setBusy(false);
    choose(undefined);
  }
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
      {registry && (
        <div className="flex w-full flex-col gap-2">
          <p>
            {registry.overridden ? "Local command" : "Registry program"} · {registry.key}{" "}
            {registry.version}
          </p>
          {editing ? (
            <>
              {local.fields}
              <p>This program runs with your access on this computer.</p>
              <div className="flex gap-2">
                <Button disabled={busy} onClick={() => edit(false)}>
                  Cancel
                </Button>
                <Button
                  disabled={busy}
                  onClick={() => {
                    const program = local.validate();
                    if (program) void switchTo(program);
                  }}
                >
                  {busy ? "Checking…" : "Save command"}
                </Button>
              </div>
            </>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button disabled={busy} onClick={() => edit(true)}>
                Use your own command
              </Button>
              {registry.overridden && (
                <Button disabled={busy} onClick={() => void switchTo(null)}>
                  Use registry program
                </Button>
              )}
            </div>
          )}
        </div>
      )}
      {supported && agent.signInUnknown && (
        <p>Sign-in could not be confirmed. You can still sign in.</p>
      )}
      {supported &&
        methods.map((item) => (
          <Button key={item.id} disabled={busy} onClick={() => choose(item)}>
            {item.name}
          </Button>
        ))}
      {selected && (
        <form
          className="flex w-full flex-col gap-2"
          key={selected.id}
          onSubmit={(event) => {
            event.preventDefault();
            void begin(selected, new FormData(event.currentTarget));
          }}
        >
          <p>
            Changing this shared sign-in stops running sessions of {agent.name}. Conversation
            history stays.
          </p>
          {selected.variables?.map((name) => (
            <label key={name}>
              {name}
              <input
                required
                name={name}
                type="password"
                autoComplete="off"
                className="block w-full bg-control p-2"
              />
            </label>
          ))}
          <Button type="submit" disabled={busy}>
            {busy ? "Signing in…" : "Sign in"}
          </Button>
          <Button type="button" disabled={busy} onClick={() => choose(undefined)}>
            Cancel
          </Button>
        </form>
      )}
      {!supported &&
        agent.state === "signed-out" &&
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
