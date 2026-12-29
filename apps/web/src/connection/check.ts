import type { MachineState } from "../desktop/server";
import {
  checkSteps,
  type CheckStep,
  type MachineSummary,
  type StepResult,
} from "../machines/interface";
import type { MachinesStore } from "../machines/store";
import { inSentence } from "../machines/name";
import { refusalOf, refusalWords } from "./words";

/** How long the check waits for the attempt to connect to settle. */
export const attemptLimitMs = 30_000;

export type StepId = CheckStep | "sign-in" | "server" | "running" | "versions";

export type StepState =
  | { outcome: "waiting" | "checking" }
  | { outcome: "not-checked" }
  | StepResult;

export interface Step {
  id: StepId;
  label: string;
  state: StepState;
}

export function stepsFor(machine: MachineSummary): Step[] {
  const where = inSentence(machine.name);
  const waiting = { outcome: "waiting" } as const;
  const ssh: Step[] =
    machine.kind === "ssh"
      ? [
          { id: "ssh", label: "SSH on this computer", state: waiting },
          { id: "address", label: `Find ${machine.host ?? machine.name}`, state: waiting },
          { id: "port", label: `Reach ${machine.host ?? machine.name}`, state: waiting },
          { id: "sign-in", label: `Sign in to ${machine.name}`, state: waiting },
        ]
      : [];
  return [
    ...ssh,
    { id: "server", label: `Whaleshark server on ${where}`, state: waiting },
    { id: "running", label: "The server is running", state: waiting },
    { id: "versions", label: "This app and the server work together", state: waiting },
  ];
}

const passed = (detail: string): StepResult => ({ outcome: "passed", detail });
const failed = (detail: string, advice: string): StepResult => ({
  outcome: "failed",
  detail,
  advice,
});

/**
 * What an attempt to connect tells about the steps after the network: the result of each, in
 * order, up to the first that fails.
 */
export function attemptResults(
  state: MachineState,
  machine: Pick<MachineSummary, "kind" | "name">,
): Partial<Record<StepId, StepResult>> {
  const where = inSentence(machine.name);
  const refusal = refusalOf(state);
  const refused = (advice: string) =>
    failed(refusal ? refusalWords[refusal].sentence(machine.name) : "", advice);
  const signedIn =
    machine.kind === "ssh" ? { "sign-in": passed(`Signed in to ${machine.name}.`) } : {};
  const installed = { ...signedIn, server: passed(`The server is installed on ${where}.`) };
  const running = { ...installed, running: passed("The server answers.") };
  switch (state.state) {
    case "connected":
      return {
        ...running,
        versions: passed(`Connected. Server version ${state.server.version}.`),
      };
    case "needs-person":
      return {
        "sign-in":
          refusal === "pairing-ended"
            ? refused("Pair this device again in Connections.")
            : refusal === "not-let-in"
              ? refused("Close this and run the line under its name on that computer.")
              : refusal === "sign-in"
                ? refused(
                    "Press Sign in and answer the question, or add your key to your SSH agent.",
                  )
                : refusal === "host-key-unknown"
                  ? refused("Press Check to compare the host key and accept it.")
                  : refusal === "not-listed"
                    ? failed(state.message, "Remove this connection if you do not know why.")
                    : refused(
                        "If you know why it changed, remove the old key from your known_hosts file in a terminal, then try again.",
                      ),
      };
    case "not-installed":
      return {
        ...signedIn,
        server: refused(
          state.reason === "no-linux"
            ? "Set up Linux on this computer, then try again."
            : state.reason === "no-systemd"
              ? "Turn it on under This computer in Connections."
              : state.reason === "missing"
                ? "Install the server there, then try again."
                : "Update the server there.",
        ),
      };
    case "not-running":
      return {
        ...installed,
        running: refused(
          "Start it there. A server that is updating its database refuses connections until it finishes.",
        ),
      };
    case "incompatible":
      return {
        ...running,
        versions: refused(
          refusal === "server-old" ? "Update the server there." : "Update this app.",
        ),
      };
    case "unavailable":
      return {
        [machine.kind === "ssh" ? "sign-in" : "running"]: failed(
          "The connection failed. Its message is shown above.",
          "Try again in a moment. If it fails again, copy the log and look at the step that failed.",
        ),
      };
    case "connecting":
      return {
        [machine.kind === "ssh" ? "sign-in" : "running"]: failed(
          "No answer yet.",
          "Try again in a moment.",
        ),
      };
  }
}

function settled(store: MachinesStore, id: string, signal: AbortSignal): Promise<MachineState> {
  return new Promise((resolve) => {
    const row = () => store.get().machines.find((row) => row.id === id);
    const current = () => row()?.state;
    const before = row()?.failedAttempts;
    let seenConnecting = false;
    const finish = () => {
      stop();
      clearTimeout(timer);
      resolve(current() ?? { state: "connecting", socket: "", machine: id });
    };
    const look = () => {
      const state = current();
      if (signal.aborted || !state) return finish();
      if (state.state === "connecting") seenConnecting = true;
      else if (seenConnecting || state.state === "connected" || row()?.failedAttempts !== before)
        finish();
    };
    const stop = store.subscribe(look);
    const timer = setTimeout(finish, attemptLimitMs);
    signal.addEventListener("abort", finish, { once: true });
    look();
  });
}

/**
 * Checks the connection step by step: first what this computer can check alone, then one attempt
 * to connect, which tells about the rest. A connection that is up is not tried again. It stops at
 * the first step that fails.
 */
export async function runCheck(
  store: MachinesStore,
  machine: MachineSummary,
  update: (steps: Step[]) => void,
  signal: AbortSignal,
): Promise<Step[]> {
  let steps = stepsFor(machine);
  const set = (id: StepId, state: StepState) => {
    steps = steps.map((step) => (step.id === id ? { ...step, state } : step));
    update(steps);
  };
  const rest = (from: number) => {
    for (const step of steps.slice(from)) set(step.id, { outcome: "not-checked" });
  };
  const current = () => store.get().machines.find((row) => row.id === machine.id);
  const connection = (row: MachineSummary | undefined) =>
    row?.active && row.state.state === "connected" ? row.state : undefined;
  for (const [index, step] of steps.entries()) {
    if (!checkSteps.includes(step.id as CheckStep)) break;
    const skipDirect = () =>
      (step.id === "address" || step.id === "port") && connection(current())?.throughHub;
    const skipped = { outcome: "skipped", detail: "Connected through the hub." } as const;
    if (skipDirect()) {
      set(step.id, skipped);
      continue;
    }
    set(step.id, { outcome: "checking" });
    const answer = store.desktop.check
      ? await store.desktop.check(machine.id, step.id as CheckStep)
      : ({ outcome: "skipped", detail: "This app cannot check this step." } as const);
    if (signal.aborted) return steps;
    const result = skipDirect() ? skipped : answer;
    set(step.id, result);
    if (result.outcome === "failed") {
      rest(index + 1);
      return steps;
    }
  }
  const first = steps.findIndex((step) => step.state.outcome === "waiting");
  for (const step of steps.slice(first)) set(step.id, { outcome: "checking" });
  const row = current();
  const connected = connection(row);
  const attempt = connected ? Promise.resolve(connected) : settled(store, machine.id, signal);
  if (row && !connected) {
    if (row.active) store.desktop.retry(machine.id);
    else store.desktop.connect(machine.id);
  }
  const state = await attempt;
  if (signal.aborted) return steps;
  const results = attemptResults(state, machine);
  let failedAt = -1;
  for (const [index, step] of steps.entries()) {
    if (index < first) continue;
    const result = results[step.id];
    if (failedAt >= 0 || !result) set(step.id, { outcome: "not-checked" });
    else {
      set(step.id, result);
      if (result.outcome === "failed") failedAt = index;
    }
  }
  return steps;
}

const outcomeWords: Record<StepState["outcome"], string> = {
  waiting: "waiting",
  checking: "checking",
  "not-checked": "not checked",
  passed: "passed",
  failed: "FAILED",
  skipped: "skipped",
};

/**
 * A log to copy: the steps and what was found, with the host and port, and the state the app
 * reached. It holds no key, password, message text, or text the remote side printed.
 */
export function checkLog(
  machine: MachineSummary,
  steps: readonly Step[],
  app: string,
  at: Date,
  state?: MachineState,
): string {
  const lines = [
    `Whaleshark connection check, ${at.toISOString()}`,
    `App: ${app}`,
    machine.kind === "ssh"
      ? `Connection: SSH to ${machine.host ?? "?"}${machine.port ? ` port ${machine.port}` : ""}`
      : "Connection: the server on this computer",
    `State: ${state?.state ?? machine.state.state}${state && "reason" in state ? ` (${state.reason})` : ""}`,
    ...steps.map((step) => {
      const { outcome } = step.state;
      const detail = "detail" in step.state ? ` ${step.state.detail}` : "";
      const advice = step.state.outcome === "failed" ? ` To do: ${step.state.advice}` : "";
      return `${step.label}: ${outcomeWords[outcome]}.${detail}${advice}`;
    }),
  ];
  return lines.join("\n");
}
