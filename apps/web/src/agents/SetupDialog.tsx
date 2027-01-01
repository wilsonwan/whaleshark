import { AgentMark } from "../agent-line/AgentMark";
import { SetupProviders } from "./SetupProviders";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { blockViewChange } from "../history/history";
import type { AgentList } from "../new-session/agents";
import { useConnection, type Agent } from "../sessions";
import { useEditingComputer } from "../settings";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Input } from "../ui/Input";
import { Revealed } from "../ui/Revealed";
import { Output } from "./Output";
import { checkPaste, RunInput } from "./RunInput";
import { type Run, type Setups } from "./runs";
import { offers, preview, states, titleFor, type Action } from "./setup";
import { InstallState } from "./SetupActions";
import { SignInRun } from "./SignInRun";
import { ProviderChoice } from "./SignInStart";

export interface Selection {
  agent: Agent;
  action: Action;
  run?: Run;
  acpMethod?: { id: string; kind: string };
}

interface Props {
  onComputer?: string;
  selection: Selection;
  setups: Setups;
  machine: string;
  select: (next: Selection | null) => void;
  list: AgentList;
  reload: () => void;
  /** Where focus goes when it closes, when the button that opened it may be gone. */
  finalFocus?: () => HTMLElement | true;
}

const results = {
  succeeded: "Succeeded",
  failed: "Failed",
  stopped: "Stopped",
  "timed-out": "Timed out",
};

function Progress({
  acpMethod,
  run,
  agent,
  machine,
  setups,
}: {
  acpMethod?: Selection["acpMethod"];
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
      ) : login && agent.setup?.signIn?.steps ? (
        <SignInRun run={run} agent={agent} setups={setups} />
      ) : (
        <>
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
          {running && owned && acpMethod?.kind !== "agent" && (
            <RunInput
              run={run}
              setups={setups}
              name={agent.name}
              machine={machine}
              raw={!!acpMethod}
            />
          )}
          {running && owned && acpMethod?.kind === "agent" && (
            <p role="status">Waiting for {agent.name} to sign in…</p>
          )}
          {summary.state !== "running" && (
            <div role="status" className="flex flex-col gap-1">
              <p>
                Command: {results[summary.state]}
                {summary.exitCode !== null && ` (exit code ${summary.exitCode})`}
              </p>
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
  useEditingComputer(setups.source);
  const { agent, action, run, acpMethod } = selection;
  const connection = useConnection();
  const methods = action === "signIn" ? agent.setup?.signIn?.providerMethods : undefined;
  const guided = action === "signIn" && agent.setup?.signIn?.steps === true;
  const [apiKey, setApiKey] = useState(false);
  const [provider, setProvider] = useState("");
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string>();
  const [confirm, setConfirm] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);
  const current =
    list.status === "listed" ? list.agents.find((item) => item.id === agent.id) : undefined;
  const before = !run && current ? preview(agent, action, provider) : null;
  const offer = !run && preview(agent, action, "");
  const latest = !run && current && preview(current, action, "");
  const changed =
    offer &&
    list.status === "listed" &&
    (!latest ||
      offer.command !== latest.command ||
      offer.docs !== latest.docs ||
      offer.required !== latest.required);
  const reason = setups.reason(agent.id, action);
  const controls = run?.owned && run.summary.state === "running";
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
  async function start(chosen?: { provider: string; key: boolean }) {
    const params = acpMethod
      ? { agent: agent.id, action: "signIn" as const, acpMethod: acpMethod.id }
      : chosen
        ? preview(agent, action, chosen.provider)?.params
        : before?.params;
    if (!params || !current || starting || expired || reason) return;
    setStarting(true);
    setError(undefined);
    const result = await setups.start({
      ...params,
      ...((chosen ? chosen.key : apiKey) && { apiKey: true }),
    });
    if (!result) return select(null);
    setStarting(false);
    if (!methods || result.ok) setProvider("");
    if (result.ok) select({ agent: current, action, run: result.value, acpMethod });
    else setError(result.failure.message);
  }
  const begun = useRef(false);
  const alone = guided && !run && !!before?.params && !before.required && !reason;
  useEffect(() => {
    if (!alone || begun.current) return;
    begun.current = true;
    void start();
  });
  const done =
    guided &&
    !!run?.owned &&
    (run.summary.state === "stopped" ||
      (run.summary.state === "succeeded" && run.summary.check === "ready"));
  useEffect(() => {
    if (done) select(null);
  }, [done, select]);
  const again =
    guided && run?.owned && run.summary.state !== "running" && !done && setups.status === "ready";
  return (
    <Dialog
      open
      title={
        <span className="flex items-center gap-2">
          <AgentMark agent={agent.id} />
          {titleFor(agent, action)}
          {props.onComputer}
        </span>
      }
      initialFocus={cancel}
      finalFocus={props.finalFocus}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      footer={
        <>
          {controls && !guided && (
            <Button disabled={run.stopping} onClick={() => void setups.control(run)}>
              {run.stopping ? "Stopping…" : "Stop"}
              {props.onComputer}
            </Button>
          )}
          {controls && guided ? (
            <Button ref={cancel} disabled={run.stopping} onClick={() => void setups.control(run)}>
              {run.stopping ? "Stopping…" : "Cancel"}
              {props.onComputer}
            </Button>
          ) : (
            <Button ref={cancel} disabled={starting} onClick={close}>
              {run ? "Close" : "Cancel"}
            </Button>
          )}
          {!run && (!guided || (before?.required ? methods : error)) && (
            <Button
              variant="primary"
              disabled={starting || expired || !!reason || !before?.params}
              onClick={() => void start()}
            >
              {!guided ? "Start" : before?.required ? "Continue" : "Try again"}
              {props.onComputer}
            </Button>
          )}
          {acpMethod && run?.owned && !controls && run.summary.state !== "succeeded" && (
            <Button disabled={starting || expired || !!reason} onClick={() => void start()}>
              Try again
            </Button>
          )}
          {(canLogin || again) && (
            <Button
              variant="primary"
              disabled={!!setups.reason(agent.id, "signIn")}
              onClick={() => select({ agent: current ?? agent, action: "signIn" })}
            >
              {again ? "Try again" : "Sign in"}
              {props.onComputer}
            </Button>
          )}
        </>
      }
    >
      {run ? (
        <>
          <Progress
            run={run}
            setups={setups}
            agent={agent}
            machine={machine}
            acpMethod={acpMethod}
          />
          {error && <p role="alert">{error}</p>}
        </>
      ) : before ? (
        <>
          {!guided && !(before.required && methods) && (
            <>
              <p>
                Whaleshark will run {agent.name}'s own sign-in on {machine}, as you:
              </p>
              <pre className="rounded-card bg-fill p-3 font-code text-code wrap-anywhere whitespace-pre-wrap select-text">
                <Revealed text={before.command} />
              </pre>
            </>
          )}
          {!guided && before.docs && (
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
              common={agent.setup?.signIn?.commonProviders}
              begin={guided ? (id, key) => void start({ provider: id, key }) : undefined}
              setups={setups}
              disabled={starting || !!reason}
              choose={(id, key) => {
                setProvider(id);
                setApiKey(key);
              }}
              added={(id) => void start({ provider: id, key: true })}
            />
          )}
          {guided && before.required && !methods && (
            <ProviderChoice
              common={agent.setup?.signIn?.commonProviders ?? []}
              disabled={starting || !!reason}
              valid={(id) => !!preview(agent, action, id)?.params}
              choose={(id) => void start({ provider: id, key: false })}
            />
          )}
          {guided && starting && <InstallState words="One moment…" />}
          {!guided && before.required && !methods && (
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
          {props.onComputer && machine + " · "}
          {setups.error} <Button onClick={setups.refresh}>Try again{props.onComputer}</Button>
        </div>
      )}
      {error && !run && (
        <p role="alert" className="text-error wrap-anywhere">
          {props.onComputer && machine + " · "}
          {error}
        </p>
      )}
      {confirm && controls && (
        <Dialog
          open
          title={`Stop signing in${props.onComputer ?? ""}?`}
          onOpenChange={(open) => setConfirm(open)}
        >
          <Button onClick={() => setConfirm(false)}>Keep signing in{props.onComputer}</Button>
          <Button
            onClick={() => {
              setConfirm(false);
              void setups.control(run);
            }}
          >
            Stop{props.onComputer}
          </Button>
        </Dialog>
      )}
    </Dialog>
  );
}
