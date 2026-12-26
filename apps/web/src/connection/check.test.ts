import { expect, test, vi } from "vite-plus/test";
import type { MachineState } from "../desktop/server";
import type { DesktopMachines, MachineSummary, StepResult } from "../machines/interface";
import { createMachinesStore } from "../machines/store";
import { attemptResults, checkLog, runCheck, stepsFor, type Step } from "./check";

const at = { socket: "", machine: "0123456789ab" };
const failedState: MachineState = {
  state: "unavailable",
  message: "secret text",
  connectedBefore: false,
  ...at,
};
const ssh: MachineSummary = {
  id: "0123456789ab",
  name: "harbor",
  kind: "ssh",
  active: true,
  host: "harbor.example",
  port: 2222,
  user: "ada",
  identityFile: "~/.ssh/key",
  state: failedState,
};

function fakeStore(
  machine: MachineSummary,
  answers: Partial<Record<string, StepResult | Promise<StepResult>>>,
  after: MachineState,
) {
  let rows = [machine];
  const listeners = new Set<(list: MachineSummary[]) => void>();
  const change = (state: MachineState) => {
    rows = [{ ...machine, state }];
    for (const listener of listeners) listener(rows);
  };
  const retry = vi.fn(() => {
    change({ state: "connecting", ...at });
    change(after);
  });
  const check = vi.fn(
    async (_id: string, step: string) =>
      answers[step] ?? { outcome: "passed", detail: `${step} ok` },
  );
  const desktop = {
    storeProblem: async () => null,
    list: async () => rows,
    onChange: (listener: (list: MachineSummary[]) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    retry,
    connect: vi.fn(),
    check,
  } as unknown as DesktopMachines;
  const store = createMachinesStore(desktop);
  store.start();
  return { store, retry, check, change };
}

test("an attempt that ends as the one before it ends the wait at once", async () => {
  const state = { state: "not-installed", reason: "missing", ...at } as MachineState;
  const machine: MachineSummary = { ...ssh, state, failedAttempts: 1 };
  let rows = [machine];
  let tell = (_list: MachineSummary[]) => {};
  const desktop = {
    storeProblem: async () => null,
    list: async () => rows,
    onChange: (listener: typeof tell) => {
      tell = listener;
      return () => {};
    },
    retry: () => {
      rows = [{ ...machine, failedAttempts: 2 }];
      tell(rows);
    },
    check: async () => ({ outcome: "passed", detail: "ok" }),
  } as unknown as DesktopMachines;
  const store = createMachinesStore(desktop);
  store.start();
  const steps = await runCheck(store, machine, () => {}, new AbortController().signal);
  expect(steps.find((step) => step.id === "server")?.state.outcome).toBe("failed");
});

const outcomes = (steps: Step[]) => steps.map((step) => [step.id, step.state.outcome]);

test("an SSH check runs the steps on this computer in turn, and stops at the first that fails", async () => {
  const { store, retry } = fakeStore(
    ssh,
    { port: { outcome: "failed", detail: "No answer.", advice: "Check it is on." } },
    failedState,
  );
  await vi.waitFor(() => expect(store.get().machines).toHaveLength(1));
  const updates: Step[][] = [];
  const steps = await runCheck(
    store,
    ssh,
    (next) => updates.push(next),
    new AbortController().signal,
  );
  expect(outcomes(steps)).toEqual([
    ["ssh", "passed"],
    ["address", "passed"],
    ["port", "failed"],
    ["sign-in", "not-checked"],
    ["server", "not-checked"],
    ["running", "not-checked"],
    ["versions", "not-checked"],
  ]);
  expect(updates[0]![0]!.state.outcome).toBe("checking");
  expect(retry).not.toHaveBeenCalled();
});

test("past the network, one attempt to connect tells which step fails", async () => {
  const after: MachineState = { state: "not-running", connectedBefore: false, ...at };
  const { store, retry } = fakeStore(ssh, {}, after);
  await vi.waitFor(() => expect(store.get().machines).toHaveLength(1));
  const steps = await runCheck(store, ssh, () => {}, new AbortController().signal);
  expect(retry).toHaveBeenCalledWith(ssh.id);
  expect(outcomes(steps).slice(3)).toEqual([
    ["sign-in", "passed"],
    ["server", "passed"],
    ["running", "failed"],
    ["versions", "not-checked"],
  ]);
});

test("each state says which step fails and what to do", () => {
  const name = { kind: "ssh" as const, name: "harbor" };
  expect(
    attemptResults({ state: "needs-person", reason: "auth", message: "m", ...at }, name),
  ).toEqual({
    "sign-in": expect.objectContaining({
      outcome: "failed",
      detail: "harbor needs you to sign in.",
    }),
  });
  expect(
    attemptResults({ state: "not-installed", reason: "missing", ...at }, name).server,
  ).toMatchObject({
    outcome: "failed",
    advice: "Install the server there, then try again.",
  });
  expect(
    attemptResults(
      {
        state: "incompatible",
        server: { name: "s", version: "1" },
        serverProtocol: 1,
        appProtocol: 2,
        ...at,
      },
      name,
    ).versions,
  ).toMatchObject({ outcome: "failed", advice: "Update the server there." });
  expect(attemptResults(failedState, { kind: "local", name: "desk" })).toEqual({
    running: expect.objectContaining({ outcome: "failed" }),
  });
  expect(stepsFor({ ...ssh, kind: "local" }).map((step) => step.id)).toEqual([
    "server",
    "running",
    "versions",
  ]);
});

test("the log holds the steps, the host and the port, and no message, user or key", () => {
  const steps = stepsFor(ssh).map((step, index) =>
    index === 3
      ? {
          ...step,
          state: attemptResults(failedState, ssh)["sign-in"]!,
        }
      : { ...step, state: { outcome: "passed" as const, detail: "fine" } },
  );
  const log = checkLog(ssh, steps, "1.2.3", new Date(0), failedState);
  expect(log).toContain("Connection: SSH to harbor.example port 2222");
  expect(log).toContain("App: 1.2.3");
  expect(log).toContain("Sign in to harbor: FAILED.");
  expect(log).not.toContain("secret text");
  expect(log).not.toContain("ada");
  expect(log).not.toContain(".ssh");
});

const connected: MachineState = {
  state: "connected",
  connection: 1,
  server: { name: "whaleshark-server", version: "0.7.0" },
  protocol: 1,
  features: [],
  ...at,
};

test("a connection that is up is not tried again", async () => {
  const { store, retry } = fakeStore({ ...ssh, state: connected }, {}, connected);
  await vi.waitFor(() => expect(store.get().machines).toHaveLength(1));
  const steps = await runCheck(
    store,
    { ...ssh, state: connected },
    () => {},
    new AbortController().signal,
  );
  expect(retry).not.toHaveBeenCalled();
  expect(steps.every((step) => step.state.outcome === "passed")).toBe(true);
});

const throughHub: MachineState = { ...connected, throughHub: true };

test("a hub disconnect during the SSH check leads to direct checks and a fresh attempt", async () => {
  const machine = { ...ssh, state: throughHub };
  const { store, retry, change } = fakeStore(machine, {}, failedState);
  await vi.waitFor(() => expect(store.get().machines).toHaveLength(1));
  const pending = runCheck(store, machine, () => {}, new AbortController().signal);
  change(failedState);
  expect(outcomes(await pending).slice(1, 4)).toEqual([
    ["address", "passed"],
    ["port", "passed"],
    ["sign-in", "failed"],
  ]);
  expect(retry).toHaveBeenCalledWith(machine.id);
});

test.each([
  ["already up", throughHub],
  ["established during the SSH check", failedState],
] as const)("a hub connection %s works without a reachable direct address", async (_, state) => {
  const machine = { ...ssh, state };
  const { store, retry, check, change } = fakeStore(
    machine,
    { address: { outcome: "failed", detail: "Address not found.", advice: "Check the host." } },
    throughHub,
  );
  await vi.waitFor(() => expect(store.get().machines).toHaveLength(1));
  const pending = runCheck(store, machine, () => {}, new AbortController().signal);
  if (state !== throughHub) change(throughHub);
  const steps = await pending;
  expect(outcomes(steps)).toEqual([
    ["ssh", "passed"],
    ["address", "skipped"],
    ["port", "skipped"],
    ["sign-in", "passed"],
    ["server", "passed"],
    ["running", "passed"],
    ["versions", "passed"],
  ]);
  expect(check).toHaveBeenCalledExactlyOnceWith(machine.id, "ssh");
  expect(retry).not.toHaveBeenCalled();
});

test.each(["address", "port"])("the hub connects during the direct %s check", async (id) => {
  const machine: MachineSummary = { ...ssh, state: { state: "connecting", ...at } };
  let finish!: (result: StepResult) => void;
  const probe = new Promise<StepResult>((resolve) => (finish = resolve));
  const { store, retry, check, change } = fakeStore(machine, { [id]: probe }, failedState);
  const pending = runCheck(store, machine, () => {}, new AbortController().signal);
  await vi.waitFor(() => expect(check).toHaveBeenCalledWith(machine.id, id));
  change(throughHub);
  finish({ outcome: "failed", detail: "No answer.", advice: "Check the host." });
  expect(outcomes(await pending)).toEqual([
    ["ssh", "passed"],
    ["address", id === "address" ? "skipped" : "passed"],
    ["port", "skipped"],
    ["sign-in", "passed"],
    ["server", "passed"],
    ["running", "passed"],
    ["versions", "passed"],
  ]);
  expect(retry).not.toHaveBeenCalled();
});
