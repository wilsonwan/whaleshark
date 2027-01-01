import {
  worktreeCacheCleanupFeature,
  worktreeSetupFeature,
  worktreeSetupStopped,
  type WorktreeSetup,
  type WorktreeSetupStep,
} from "@whaleshark/protocol";
import {
  Check,
  ChevronDown,
  Circle,
  CircleX,
  LoaderCircle,
  Minus,
  Terminal,
  X,
} from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  connectionId,
  hasFeature,
  useConnection,
  useFromSource,
  useSource,
  type Outcome,
  type WorktreeDetails,
} from "../sessions";
import { ProjectCommands } from "../settings";
import { showTerminal } from "../terminals";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { Revealed } from "../ui/Revealed";
import { clockAhead } from "./Jobs";

const refreshMs = 800;
const retryRefreshMs = 3000;
const retryWarning = `${worktreeSetupStopped} Check for it before retrying to avoid starting a second copy.`;
const titles = {
  running: "Preparing worktree",
  succeeded: "Starting agent",
  failed: "Worktree setup failed",
  cancelled: "Worktree setup cancelled",
  skipped: "Worktree setup skipped",
};
const labels = {
  fetch: "Fetch base",
  checkout: "Check out branch",
  copy: "Copy configured files",
  submodules: "Set up submodules",
  agent: "Start agent",
};
const icons = {
  running: LoaderCircle,
  pending: Circle,
  succeeded: Check,
  failed: CircleX,
  skipped: Minus,
  cancelled: X,
};

function duration(ms: number) {
  return ms < 1000
    ? Math.max(0, Math.floor(ms)) + "ms"
    : (Math.floor(ms / 100) / 10).toFixed(1) + "s";
}

function agentState(setup: WorktreeSetup) {
  return setup.steps.find((step) => step.kind === "agent")?.state;
}

function preparingWorktree(setup: WorktreeSetup) {
  const agent = agentState(setup);
  return setup.state === "running" || agent === "running" || agent === "pending";
}

function retryable(state: WorktreeSetup["state"]) {
  return state === "failed" || state === "cancelled";
}

function Step({ step, name }: { step: WorktreeSetupStep; name: string }) {
  const { state, elapsedMs, kind, reason } = step;
  const Icon = icons[state];
  return (
    <div className="flex min-w-0 items-center gap-2" title={reason}>
      <Icon
        aria-hidden
        className={cx(
          "size-3.5 shrink-0",
          state === "running" && "animate-spin text-working",
          state === "succeeded" && "text-done",
          state === "failed" && "text-error",
          (state === "pending" || state === "skipped") && "text-muted",
        )}
      />
      <span className={cx("min-w-0 flex-1 wrap-anywhere", state === "skipped" && "text-muted")}>
        {kind === "setup" ? (
          <>
            Run <Revealed text={name} />
          </>
        ) : (
          labels[kind]
        )}
        <span className="sr-only"> {state}</span>
      </span>
      <span className="shrink-0 text-meta text-muted tabular-nums">
        {elapsedMs === undefined ? "—" : duration(elapsedMs)}
      </span>
    </div>
  );
}

function Output({ session, terminal, live }: { session: string; terminal: string; live: boolean }) {
  const source = useSource();
  const [output, setOutput] = useState("");
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      const result = await source.readTerminal(session, terminal);
      if (!active) return;
      if (result.ok) {
        const lines = result.value;
        let end = lines.length;
        while (end && !lines[end - 1]!.trim()) end--;
        setOutput(lines.slice(Math.max(0, end - (live ? 4 : 16)), end).join("\n"));
      } else setOutput(result.failure.message);
      if (live) timer = setTimeout(() => void refresh(), refreshMs);
    }
    void refresh();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [source, session, terminal, live]);
  return (
    <pre
      aria-label="Setup output"
      className={cx(
        "my-1.5 overflow-auto rounded-md bg-fill px-2 py-1.5 font-code text-code select-text",
        live ? "max-h-24" : "max-h-48",
      )}
    >
      <Revealed text={output || (live ? "Waiting for output…" : "No output.")} controls />
    </pre>
  );
}

function Details({ session, line }: { session: string; line: string }) {
  const source = useSource();
  const [result, setResult] = useState<Outcome<WorktreeDetails>>();
  useEffect(() => {
    let active = true;
    void source.worktreeDetails(session).then((response) => {
      if (active) setResult(response);
    });
    return () => {
      active = false;
    };
  }, [source, session]);
  const fields = [["Command", line]];
  if (result?.ok) {
    const {
      sessionFolder,
      branch,
      base: { given, commit },
    } = result.value;
    const base =
      given.kind === "current"
        ? "Current"
        : given.kind === "local"
          ? given.branch
          : given.remote + "/" + given.branch;
    fields.unshift(
      ["Branch", branch],
      ["Base", base + " · " + commit.slice(0, 10)],
      ["Working folder", sessionFolder],
    );
  }
  return (
    <div className="border-t border-line pt-2">
      <dl className="flex flex-col gap-1.5 select-text">
        {fields.map(([key, value]) => (
          <div key={key} className="flex flex-wrap items-baseline gap-x-3">
            <dt className="w-28 text-muted">{key}</dt>
            <dd className="min-w-32 flex-1 font-code text-code wrap-anywhere whitespace-pre-wrap">
              <Revealed text={value!} controls ignorables />
            </dd>
          </div>
        ))}
      </dl>
      {result && !result.ok && <p role="alert">{result.failure.message}</p>}
    </div>
  );
}

export function CleanupNotice({
  session,
  cleanup,
  text,
  seq,
}: {
  session: string;
  cleanup: string;
  text: string;
  seq: number;
}) {
  const [expanded, expand] = useState(false);
  const connection = useConnection();
  const id = connectionId(connection);
  const supported =
    id !== null &&
    hasFeature(connection, worktreeCacheCleanupFeature) &&
    hasFeature(connection, worktreeSetupFeature);
  return (
    <div
      role="note"
      data-seq={seq}
      aria-label="Cache cleanup"
      className="min-w-0 rounded-row bg-fill px-3 py-2 text-small"
    >
      <button
        type="button"
        className="flex w-full items-center gap-1 text-left"
        aria-expanded={expanded}
        onClick={() => expand(!expanded)}
      >
        <ChevronDown aria-hidden className={cx("size-4 shrink-0", expanded && "rotate-180")} />
        <span className="truncate">
          <Revealed text={text.split("\n")[0]!} />
        </span>
      </button>
      {expanded && (
        <div className="mt-2 flex flex-col gap-2 wrap-anywhere">
          <p className="whitespace-pre-wrap select-text">
            <Revealed text={text.slice(text.indexOf("\n") + 1)} controls ignorables />
          </p>
          {supported ? (
            <LiveSetup
              key={JSON.stringify([session, id, cleanup])}
              session={session}
              cleanup={cleanup}
              ahead={clockAhead(connection)}
            />
          ) : (
            <p>Reinstall packages or rebuild manually in the worktree.</p>
          )}
        </div>
      )}
    </div>
  );
}

export function WorktreeSetupCard({ session }: { session: string }) {
  const connection = useConnection();
  const id = connectionId(connection);
  if (id === null || !hasFeature(connection, worktreeSetupFeature)) return null;
  return (
    <LiveSetup
      key={JSON.stringify([session, id])}
      session={session}
      ahead={clockAhead(connection)}
    />
  );
}

function LiveSetup({
  session,
  ahead,
  cleanup,
}: {
  session: string;
  ahead: number;
  cleanup?: string;
}) {
  const source = useSource();
  const [pending, setPending] = useState(false);
  const statusId = useId();
  const [setup, setSetup] = useState<WorktreeSetup | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState("");
  const [readError, setReadError] = useState("");
  const [details, expand] = useState(false);
  const [editing, edit] = useState(false);
  const follows = useCallback(
    (next: WorktreeSetup) => next.cacheCleanup === cleanup || (!cleanup && !!next.fromStart),
    [cleanup],
  );
  const shown = useRef<string | undefined>(undefined);
  const showAttempt = useCallback((next: WorktreeSetup | null) => {
    shown.current = next?.attempt;
    setSetup(next);
    fail("");
    expand(false);
  }, []);
  const row = useFromSource((state) => state?.sessions.find((s) => s.id === session));
  const project = useFromSource((state) => state?.projects.find((p) => p.id === row?.project));
  const tree = row?.worktree?.state;
  useEffect(() => {
    if (busy) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      const result = cleanup
        ? await source.cleanupSetup(session)
        : await source.worktreeSetup(session);

      if (!active) return;
      if (!result.ok) {
        setReadError(result.failure.message);
        timer = setTimeout(() => void refresh(), retryRefreshMs);
        return;
      }
      setReadError("");
      const snapshot = result.value && "setup" in result.value ? result.value : undefined;
      const waiting = !!cleanup && snapshot?.pendingCleanup === cleanup;
      setPending(waiting);
      const next = result.value && "setup" in result.value ? result.value.setup : result.value;
      if (waiting) timer = setTimeout(() => void refresh(), retryRefreshMs);
      if (shown.current === next?.attempt) setSetup(next);
      else showAttempt(next);
      if (!next || waiting || !follows(next)) return;
      if (preparingWorktree(next)) timer = setTimeout(() => void refresh(), refreshMs);
      else if (retryable(next.state)) timer = setTimeout(() => void refresh(), retryRefreshMs);
    }
    void refresh();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [source, session, busy, tree, row?.workingSince, showAttempt, cleanup, follows]);

  if (cleanup && pending) {
    const command = project?.commands?.find((item) => item.setup);
    async function run() {
      if (!cleanup || busy) return;
      setBusy(true);
      fail("");
      const reply = await source.setupAfterCleanup(session, cleanup);
      if (reply.ok) {
        setPending(false);
        showAttempt(reply.value);
      } else fail(reply.failure.message);
      setBusy(false);
    }
    return (
      <>
        {tree === "ready" && row?.archivedAt === null && command ? (
          <Button
            size="small"
            disabled={busy || row.state === "working" || row.state === "needs-you"}
            onClick={() => void run()}
          >
            Run setup again
          </Button>
        ) : (
          <p>
            {row?.archivedAt != null ? "Unarchive this session to run setup. " : ""}Choose a setup
            command in the folder’s commands or rebuild manually in an available worktree.
          </p>
        )}
        {(error || readError) && (
          <p role="alert">
            <Revealed text={error || readError} />
          </p>
        )}
      </>
    );
  }
  if (cleanup && readError && !setup)
    return (
      <p role="alert">
        <Revealed text={readError} />
      </p>
    );
  if (!setup || !follows(setup)) return null;
  const { attempt, state, command, steps, terminal, started, ended, reason, exitCode } = setup;
  const agent = agentState(setup);
  const agentFailed = agent === "failed" || agent === "cancelled";
  const running = state === "running";
  const preparing = running || state === "succeeded";
  const startingAgent = state === "succeeded" && preparingWorktree(setup);
  const complete = state === "succeeded" && !agentFailed && !startingAgent;
  if (complete && !(editing && project)) return null;
  const title =
    state === "succeeded" && agentFailed ? "Setup complete. Agent did not start." : titles[state];
  const now = Date.now() + ahead;
  const total = (startingAgent ? now : (ended ?? now)) - started;
  const canRetry = retryable(state);
  const waiting = setup.waitForSetup && agent === "pending" && (running || canRetry);
  const problem =
    reason ??
    (exitCode !== undefined
      ? "The command exited with code " + exitCode + "."
      : titles[state] + ".");
  async function change() {
    if (busy) return;
    setBusy(true);
    setReadError("");
    fail("");
    const result = running
      ? await source.cancelWorktreeSetup(session, attempt)
      : await source.retryWorktreeSetup(session, attempt);
    if (result.ok) {
      showAttempt(result.value);
    } else fail(result.failure.message);
    setBusy(false);
  }

  return (
    <section
      aria-label="Worktree setup"
      className={cx(
        "flex w-full min-w-0 flex-col gap-2 rounded-xl border bg-sheet px-3.5 py-3 text-small",
        state === "failed" ? "border-error/50" : "border-line",
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <h3
          className={cx(
            "flex items-center gap-1.5 text-ui font-medium",
            state === "failed" && "text-error",
          )}
        >
          {state === "failed" && <CircleX aria-hidden className="size-4" />}
          {complete ? "Worktree setup complete" : title}
        </h3>
        <span className="text-meta text-muted tabular-nums">{duration(total)}</span>
      </div>
      {!preparing && (
        <p id={statusId} role={state === "failed" ? "alert" : "status"} className="wrap-anywhere">
          {tree === "ready" && "The worktree is available. "}
          <Revealed text={state === "cancelled" ? retryWarning : problem} />
        </p>
      )}
      {waiting ? (
        <p className="text-muted">
          {running
            ? "The agent is waiting for setup."
            : "The agent has not started. Retry setup to send your first message."}
        </p>
      ) : !setup.cacheCleanup &&
        (running || canRetry) &&
        (agent === "succeeded" || agent === "skipped") ? (
        <p className="text-muted">The agent has already started.</p>
      ) : null}
      {((preparing && !complete) || waiting || details) && (
        <div className="flex flex-col gap-1">
          {steps.map((step) => (
            <div key={step.kind}>
              <Step step={step} name={command.name} />
              {step.kind === "setup" && terminal && (running || details) && (
                <Output key={attempt} session={session} terminal={terminal} live={running} />
              )}
              {details && step.kind !== "setup" && step.reason && (
                <p className="pl-5.5 text-meta text-muted wrap-anywhere">{step.reason}</p>
              )}
            </div>
          ))}
        </div>
      )}
      {details && <Details session={session} line={command.line} />}
      <div className="-mx-1.5 flex flex-wrap items-center gap-1">
        <Button
          size="small"
          variant="quiet"
          aria-expanded={details}
          onClick={() => expand(!details)}
          icon={<ChevronDown className={cx("size-3.5", details && "rotate-180")} />}
        >
          Details
        </Button>
        {terminal && (
          <Button
            size="small"
            variant="quiet"
            icon={<Terminal className="size-3.5" />}
            onClick={() => showTerminal(terminal)}
          >
            Open terminal
          </Button>
        )}
        {(canRetry || editing) && project && (
          <Button
            size="small"
            variant="quiet"
            aria-expanded={editing}
            disabled={busy}
            onClick={() => edit(!editing)}
          >
            Edit commands
          </Button>
        )}
        {(running || canRetry) && (
          <Button
            className="ml-auto"
            size="small"
            aria-describedby={state === "cancelled" ? statusId : undefined}
            disabled={busy || (canRetry && editing)}
            onClick={() => void change()}
          >
            {running ? (editing ? "Cancel setup" : "Cancel") : "Retry"}
          </Button>
        )}
      </div>
      {editing && project && (
        <ProjectCommands
          project={project}
          offline={false}
          onSaved={() => {
            edit(false);
            fail("");
          }}
        />
      )}
      {(error || readError) && (
        <p role="alert" className="text-error wrap-anywhere">
          <Revealed text={error || readError} />
        </p>
      )}
    </section>
  );
}
