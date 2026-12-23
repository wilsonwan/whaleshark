import type { SetupKey, SetupStep } from "@whaleshark/protocol";
import { ChevronRight } from "lucide-react";
import { useState } from "react";
import { useCopy } from "../help";
import type { Agent } from "../sessions";
import { Button, ButtonLink } from "../ui/Button";
import { Input } from "../ui/Input";
import { Revealed } from "../ui/Revealed";
import { Switch } from "../ui/Switch";
import { Output } from "./Output";
import { checkPaste, RunInput } from "./RunInput";
import type { Run, Setups } from "./runs";
import { InstallState } from "./SetupActions";
import { states, validLine } from "./setup";

const keys: [SetupKey, string][] = [
  ["enter", "Enter"],
  ["up", "↑"],
  ["down", "↓"],
  ["left", "←"],
  ["right", "→"],
  ["tab", "Tab"],
  ["escape", "Esc"],
];

function Code({ code }: { code: string }) {
  const [copied, copy] = useCopy();
  return (
    <div className="flex flex-col gap-1">
      <p>Enter this code on the page:</p>
      <div className="flex items-center gap-2 rounded-card bg-fill py-2 pr-2 pl-3.5">
        <code className="min-w-0 flex-1 text-title select-text wrap-anywhere">{code}</code>
        <Button size="small" onClick={() => void copy(code)}>
          {copied === "copied" ? "Copied" : "Copy"}
        </Button>
      </div>
      {copied === "failed" && (
        <p role="alert" className="text-small text-error">
          Could not copy it. Select the text instead.
        </p>
      )}
    </div>
  );
}

type Ask = NonNullable<SetupStep["ask"]>;

function LineField({
  ask,
  run,
  setups,
}: {
  ask: Extract<Ask, { kind: "line" }>;
  run: Run;
  setups: Setups;
}) {
  const [line, setLine] = useState("");
  const [shown, setShown] = useState(false);
  const secret = run.apiKey || ask.secret;
  const ready = !run.sending && !run.stopping && (line === "" ? !!ask.optional : validLine(line));
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (!ready) return;
        void setups.control(run, line === "" ? { key: "enter" } : { text: line });
        setLine("");
      }}
    >
      <label className="flex min-w-0 flex-col gap-1">
        <span className="wrap-anywhere">
          <Revealed text={ask.question} />
        </span>
        <Input
          mono
          type={secret && !shown ? "password" : "text"}
          autoComplete="off"
          spellCheck={false}
          value={line}
          disabled={run.stopping}
          onPaste={checkPaste}
          onChange={(event) => setLine(event.target.value)}
        />
      </label>
      <div className="flex items-center justify-between gap-2">
        {secret ? (
          <Switch label="Show what I type" checked={shown} onCheckedChange={setShown} />
        ) : (
          <span />
        )}
        <Button type="submit" variant={run.link ? "default" : "primary"} disabled={!ready}>
          Continue
        </Button>
      </div>
    </form>
  );
}

function Choices({
  ask,
  step,
  run,
  setups,
}: {
  ask: Extract<Ask, { kind: "choice" }>;
  step: number;
  run: Run;
  setups: Setups;
}) {
  return (
    <div role="group" aria-label={ask.question} className="flex flex-col gap-2">
      <p className="wrap-anywhere">
        <Revealed text={ask.question} />
      </p>
      {ask.options.map((option, choice) => (
        <Button
          key={choice}
          disabled={run.sending || run.stopping}
          onClick={() => void setups.control(run, { choice, step })}
        >
          {option}
        </Button>
      ))}
    </div>
  );
}

function Details({ run, name, setups }: { run: Run; name: string; setups: Setups }) {
  return (
    <details className="group">
      <summary className="flex w-fit cursor-default items-center gap-1 text-small text-muted">
        <ChevronRight aria-hidden className="size-3.5 transition-transform group-open:rotate-90" />
        Show details
      </summary>
      <div className="flex flex-col gap-3 pt-2">
        <Output text={run.text} />
        {run.summary.state === "running" && (
          <>
            <RunInput run={run} setups={setups} name={name} raw />
            <div role="group" aria-label="Keys" className="flex flex-wrap gap-1.5">
              {keys.map(([key, label]) => (
                <Button
                  key={key}
                  size="small"
                  aria-label={`Press ${key}`}
                  disabled={run.sending || run.stopping}
                  onClick={() => void setups.control(run, { key })}
                >
                  {label}
                </Button>
              ))}
            </div>
          </>
        )}
      </div>
    </details>
  );
}

function Ended({ run, agent }: { run: Run; agent: Agent }) {
  const { state, check, apiKeyFailed } = run.summary;
  if (state === "stopped") return <p role="status">Sign-in was stopped.</p>;
  if (state === "succeeded")
    return (
      <p role="status">
        {check === "ready" || check === null
          ? `${agent.name} finished its sign-in.`
          : `${agent.name} finished its sign-in, but it is not ready: ${states[check]}.`}
      </p>
    );
  return (
    <div role="alert" className="flex flex-col gap-1">
      <p>
        {state === "timed-out"
          ? `Signing in to ${agent.name} took too long.`
          : `Signing in to ${agent.name} did not work.`}
      </p>
      {apiKeyFailed && <p>Check the provider and the key.</p>}
      {run.step?.problem && (
        <p className="text-error wrap-anywhere">
          <Revealed text={run.step.problem} />
        </p>
      )}
    </div>
  );
}

/** A sign-in of this app, as the few things a person has to do. */
export function SignInRun({ run, agent, setups }: { run: Run; agent: Agent; setups: Setups }) {
  const { step, link } = run;
  const ask = step?.ask;
  const running = run.summary.state === "running";
  return (
    <>
      {!running && <Ended run={run} agent={agent} />}
      {running && (
        <>
          {step?.code && <Code code={step.code} />}
          {link && (
            <div>
              <ButtonLink href={link} variant="primary">
                Open the sign-in page
              </ButtonLink>
            </div>
          )}
          {ask?.kind === "line" && (
            <LineField key={ask.question} ask={ask} run={run} setups={setups} />
          )}
          {ask?.kind === "choice" && (
            <Choices ask={ask} step={step!.step} run={run} setups={setups} />
          )}
          {ask?.kind === "unknown" && (
            <p role="status">{agent.name} asks for something else. Answer it in the details.</p>
          )}
          {!ask && <InstallState words={link ? "Waiting for you to sign in…" : "One moment…"} />}
        </>
      )}
      <Details run={run} name={agent.name} setups={setups} />
    </>
  );
}
