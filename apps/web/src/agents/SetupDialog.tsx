import { AgentMark } from "../agent-line/AgentMark";
import { SetupProviders } from "./SetupProviders";
import { useLayoutEffect, useRef, useState, type ClipboardEvent } from "react";
import { blockViewChange } from "../history/history";
import type { AgentList } from "../new-session/agents";
import { useConnection, type Agent } from "../sessions";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Input } from "../ui/Input";
import { Revealed } from "../ui/Revealed";
import { ScrollArea } from "../ui/ScrollArea";
import { Switch } from "../ui/Switch";
import { type Run, type Setups } from "./runs";
import { offers, preview, states, titleFor, unattended, validLine, type Action } from "./setup";

export interface Selection {
  agent: Agent;
  action: Action;
  run?: Run;
  /** Why an install did not start. */
  error?: string;
}

interface Props {
  selection: Selection;
  setups: Setups;
  machine: string;
  select: (next: Selection | null) => void;
  list: AgentList;
  reload: () => void;
  /** Where focus goes when it closes, when the button that opened it may be gone. */
  finalFocus?: () => HTMLElement | true;
}

function Output({ text }: { text: string }) {
  const content = useRef<HTMLPreElement>(null);
  const follow = useRef(true);
  useLayoutEffect(() => {
    const viewport = content.current?.closest<HTMLElement>('[role="region"]');
    if (viewport && follow.current) viewport.scrollTop = viewport.scrollHeight;
  }, [text]);
  return (
    <div
      onScrollCapture={(event) => {
        const viewport = event.target as HTMLElement;
        follow.current = viewport.scrollHeight - viewport.scrollTop <= viewport.clientHeight + 1;
      }}
    >
      <ScrollArea aria-label="Setup output" className="h-52 rounded-card bg-fill">
        <pre
          ref={content}
          className="p-3 font-code text-code wrap-anywhere whitespace-pre-wrap select-text"
        >
          <Revealed text={text} controls />
        </pre>
      </ScrollArea>
    </div>
  );
}

function checkPaste(event: ClipboardEvent<HTMLInputElement>) {
  const field = event.currentTarget;
  const text =
    field.value.slice(0, field.selectionStart ?? 0) +
    event.clipboardData.getData("text/plain") +
    field.value.slice(field.selectionEnd ?? 0);
  if (!validLine(text)) event.preventDefault();
}

function RunInput({
  run,
  setups,
  name,
  machine,
}: {
  run: Run;
  setups: Setups;
  name: string;
  machine: string;
}) {
  const [line, setLine] = useState("");
  const [hide, setHide] = useState(true);
  const canSend = !run.sending && !run.stopping && validLine(line);
  function send() {
    if (!canSend) return;
    void setups.control(run, { text: line });
    setLine("");
  }
  return (
    <>
      {run.summary.action === "install" && (
        <p className="text-small text-muted">
          Every device connected to {machine} sees the output, including anything the installer
          echoes back.
        </p>
      )}
      <div className="flex items-end gap-2">
        <label className="flex min-w-0 flex-1 flex-col gap-1">
          Type into {name}
          <Input
            mono
            type={run.apiKey || hide ? "password" : "text"}
            autoComplete="off"
            spellCheck={false}
            value={line}
            disabled={run.stopping}
            onPaste={checkPaste}
            onChange={(event) => setLine(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Enter") {
                event.preventDefault();
                if (line === "") void setups.control(run, { key: "enter" });
                else send();
              } else if (line === "" && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
                event.preventDefault();
                void setups.control(run, { key: event.key === "ArrowUp" ? "up" : "down" });
              }
            }}
          />
        </label>
        <Button disabled={!canSend} onClick={send}>
          Send
        </Button>
      </div>
      {run.apiKey ? (
        <p>Enter your API key when {name} prompts you. Output stays hidden after you send it.</p>
      ) : (
        <Switch label="Hide what I type" checked={hide} onCheckedChange={setHide} />
      )}
    </>
  );
}

const results = {
  succeeded: "Succeeded",
  failed: "Failed",
  stopped: "Stopped",
  "timed-out": "Timed out",
};

function Progress({
  run,
  agent,
  machine,
  setups,
}: {
  run: Run;
  agent: Agent;
  machine: string;
  setups: Setups;
}) {
  const { summary, owned } = run;
  const login = summary.action === "signIn";
  const running = summary.state === "running";
  return (
    <>
      {run.interrupted && <p role="status">The connection was lost. This stops sign-in.</p>}
      {run.missing ? (
        <p role="status">The setup result is unavailable.</p>
      ) : running && login && !owned ? (
        !run.interrupted && <p>Signing in on another window or device.</p>
      ) : summary.waiting ? (
        <p role="status">Waiting for another installation to finish.</p>
      ) : (
        <>
          {summary.reason && (
            <p role="alert" className="text-error wrap-anywhere">
              {summary.reason}
            </p>
          )}
          {(!login || owned) && <Output text={run.text} />}
          {running && owned && login && run.link && (
            <a
              href={run.link}
              aria-label="Open the sign-in page"
              target="_blank"
              rel="noreferrer"
              className="wrap-anywhere underline select-text"
            >
              Open the sign-in page
              <span className="block font-code text-code">
                <Revealed text={run.link} />
              </span>
            </a>
          )}
          {running && owned && (login || !unattended(agent)) && (
            <RunInput run={run} setups={setups} name={agent.name} machine={machine} />
          )}
          {summary.state !== "running" && (
            <div role="status" className="flex flex-col gap-1">
              {!summary.reason && (
                <p>
                  Command: {results[summary.state]}
                  {summary.exitCode !== null && ` (exit code ${summary.exitCode})`}
                </p>
              )}
              {summary.apiKeyFailed && (
                <p>
                  API key sign-in failed. Check the provider and key, then try signing in again.
                </p>
              )}
              {summary.check && (
                <p>
                  {agent.name}: {states[summary.check]}
                </p>
              )}
              {login && agent.setup?.signIn?.provider && summary.check === "ready" && (
                <p>Ready does not confirm sign-in to a particular provider.</p>
              )}
            </div>
          )}
        </>
      )}
      {run.error && (
        <p role="alert" className="text-error wrap-anywhere">
          {run.error}
        </p>
      )}
    </>
  );
}

export function SetupDialog(props: Props) {
  const { selection, setups, select, machine, list, reload } = props;
  const { agent, action, run } = selection;
  const connection = useConnection();
  const methods = action === "signIn" ? agent.setup?.signIn?.providerMethods : undefined;
  const [apiKey, setApiKey] = useState(false);
  const [provider, setProvider] = useState("");
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState(selection.error);
  const [confirm, setConfirm] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);
  const current =
    list.status === "listed" ? list.agents.find((item) => item.id === agent.id) : undefined;
  const before =
    current && (!run || action === "install") ? preview(agent, action, provider) : null;
  const offer = !run && preview(agent, action, "");
  const latest = !run && current && preview(current, action, "");
  const changed =
    offer &&
    list.status === "listed" &&
    (!latest ||
      offer.command !== latest.command ||
      offer.docs !== latest.docs ||
      offer.required !== latest.required);
  const install = action === "install";
  const queues = install && unattended(agent);
  const reason = setups.reason(agent.id, action, queues);
  const running = run?.summary.state === "running";
  const controls = running && (run.owned || queues);
  const again = install && !!before && (!run || !!run.summary.reason);
  const online = setups.status !== "offline";
  const canLogin =
    run &&
    setups.status === "ready" &&
    current &&
    offers(current).signIn &&
    (run.missing || run.summary.state !== "running") &&
    (run.interrupted || run.summary.check === "signed-out");
  const connected =
    connection.source === "server" && connection.state.state === "connected"
      ? connection.state.connection
      : null;
  const [openedOn] = useState(connected);
  const expired = connected !== openedOn || !!changed;
  useLayoutEffect(() => {
    if (!run && !starting && expired) select(null);
    if (connected !== openedOn) setProvider("");
    if (!controls) setConfirm(false);
  }, [run, starting, expired, connected, openedOn, controls, select]);
  useLayoutEffect(() => {
    if (action !== "signIn" || (!starting && !controls)) return;
    return blockViewChange(() => {
      if (controls && !run.stopping) setConfirm(true);
    });
  }, [action, starting, controls, run]);
  useLayoutEffect(
    () => () => {
      if (run) setups.close(run);
    },
    [setups, run],
  );

  function close() {
    if (starting) return;
    if (controls && action === "signIn") {
      if (!run.stopping) setConfirm(true);
    } else select(null);
  }
  async function start(added?: string) {
    const params = added ? preview(agent, action, added)?.params : before?.params;
    if (!params || !current || starting || expired || reason) return;
    setStarting(true);
    setError(undefined);
    const result = await setups.start(
      { ...params, ...((apiKey || added) && { apiKey: true }) },
      queues,
    );
    if (!result) return select(null);
    setStarting(false);
    if (!methods || result.ok) setProvider("");
    if (result.ok) select({ agent: current, action, run: result.value });
    else setError(result.failure.message);
  }
  return (
    <Dialog
      open
      title={
        <span className="flex items-center gap-2">
          <AgentMark agent={agent.id} />
          {titleFor(agent, action)}
        </span>
      }
      initialFocus={cancel}
      finalFocus={props.finalFocus}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      footer={
        <>
          {controls && (
            <Button disabled={run.stopping} onClick={() => void setups.control(run)}>
              {run.stopping ? "Stopping…" : "Stop"}
            </Button>
          )}
          <Button ref={cancel} disabled={starting} onClick={close}>
            {run ? "Close" : "Cancel"}
          </Button>
          {(!run || again) && (
            <Button
              variant="primary"
              disabled={starting || expired || !!reason || !before?.params}
              onClick={() => void start()}
            >
              {install ? "Try again" : "Start"}
            </Button>
          )}
          {canLogin && (
            <Button
              variant="primary"
              disabled={!!setups.reason(agent.id, "signIn")}
              onClick={() => select({ agent: current, action: "signIn" })}
            >
              Sign in
            </Button>
          )}
        </>
      }
    >
      {run ? (
        <Progress run={run} setups={setups} agent={agent} machine={machine} />
      ) : install ? null : before ? (
        <>
          {!(before.required && methods) && (
            <>
              <p>
                Whaleshark will run {agent.name}'s own sign-in on {machine}, as you:
              </p>
              <pre className="rounded-card bg-fill p-3 font-code text-code wrap-anywhere whitespace-pre-wrap select-text">
                <Revealed text={before.command} />
              </pre>
            </>
          )}
          {before.docs && (
            <a
              className="wrap-anywhere underline select-text"
              href={before.docs}
              target="_blank"
              rel="noreferrer"
            >
              From <Revealed text={before.docs} />
            </a>
          )}
          {before.required && methods && (
            <SetupProviders
              agent={agent.id}
              name={agent.name}
              canAdd={methods.canAdd}
              setups={setups}
              disabled={starting || !!reason}
              choose={(id, key) => {
                setProvider(id);
                setApiKey(key);
              }}
              added={(id) => void start(id)}
            />
          )}
          {before.required && !methods && (
            <label className="flex flex-col gap-1">
              Provider
              <Input
                aria-label="Provider"
                value={provider}
                disabled={starting}
                autoComplete="off"
                spellCheck={false}
                onPaste={checkPaste}
                onChange={(event) => setProvider(event.target.value)}
              />
              <span className="text-small text-muted">
                Use 1–64 letters (A–Z, a–z), digits, dots, underscores or hyphens. Start with a
                letter or digit.
              </span>
            </label>
          )}
        </>
      ) : (
        list.status === "listed" && !starting && <p>This action is no longer available.</p>
      )}
      {!run && reason && !starting && <p>{reason}</p>}
      {run && !online && <p>Disconnected from {machine}.</p>}
      {list.status === "failed" && (
        <div role="alert">
          {list.message} <Button onClick={reload}>Try again</Button>
        </div>
      )}
      {setups.error && (
        <div role="alert">
          {setups.error} <Button onClick={setups.refresh}>Try again</Button>
        </div>
      )}
      {error && (!run || install) && (
        <p role="alert" className="text-error wrap-anywhere">
          {error}
        </p>
      )}
      {confirm && controls && (
        <Dialog open title="Stop signing in?" onOpenChange={(open) => setConfirm(open)}>
          <Button onClick={() => setConfirm(false)}>Keep signing in</Button>
          <Button
            onClick={() => {
              setConfirm(false);
              void setups.control(run);
            }}
          >
            Stop
          </Button>
        </Dialog>
      )}
    </Dialog>
  );
}
