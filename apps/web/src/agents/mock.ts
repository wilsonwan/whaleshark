import { maxEndedSetups, type SetupRun } from "@whaleshark/protocol";
import { type Agent, type SetupEvent, type SetupSource, failed, ok } from "../sessions";

export const sampleSetup = {
  install: {
    command: "sample install",
    docs: "https://example.org/install",
    unattended: true as const,
  },
  signIn: { command: "sample login", docs: null, provider: false, steps: true as const },
};

export function mockSetup(agents: Agent[]): SetupSource {
  const listeners = new Set<(event: SetupEvent) => void>();
  const active = new Map<string, SetupRun & { text?: string }>();
  const ended: SetupRun[] = [];
  function emit(event: SetupEvent) {
    for (const listener of listeners) listener(event);
  }
  function finish(id: string, stopped = false) {
    const entry = active.get(id);
    if (!entry) return failed<void>("This run has ended.", "not_found");
    active.delete(id);
    const { text: _text, ...run } = entry;
    const index = agents.findIndex((agent) => agent.id === run.agent);
    const agent = agents[index]!;
    const needsLogin = run.action === "install" && agent.setup?.signIn;
    const check = stopped ? agent.state : needsLogin ? "signed-out" : "ready";
    if (!stopped) {
      agents[index] = {
        ...agent,
        state: check,
        version:
          run.action === "install" ? (agent.release?.latestVersion ?? "1.0.0") : agent.version,
        ...(run.action === "install" &&
          agent.release && { release: { ...agent.release, newer: false } }),
        message: needsLogin ? "Sign in to continue." : null,
      };
      emit({
        name: "agents.setupOutput",
        data: { run: id, text: run.action === "install" ? "Installed.\n" : "Signed in.\n" },
      });
    }
    const summary: SetupRun = {
      ...run,
      state: stopped ? "stopped" : "succeeded",
      ended: Date.now(),
      exitCode: stopped ? null : 0,
      check,
    };
    ended.unshift(summary);
    ended.splice(maxEndedSetups);
    emit({ name: "agents.setupChanged", data: { run: summary } });
    return ok(undefined);
  }

  return {
    subscribeSetup(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setupProviders: async () => failed("Provider setup is unavailable."),
    setupRuns: async (receive) => {
      const cutoff = Date.now() - 10 * 60_000;
      const runs = [...active.values(), ...ended.filter((run) => run.ended! > cutoff)];
      receive?.(runs);
      return ok(runs);
    },
    setupStart: async ({ agent, action }) => {
      const id = crypto.randomUUID();
      const run: SetupRun = {
        id,
        agent,
        action,
        state: "running",
        started: Date.now(),
        ended: null,
        exitCode: null,
        check: null,
      };
      const text = action === "install" ? "Downloading…\nInstalling…\n" : "Enter a sample code.\n";
      active.set(id, action === "install" ? { ...run, text } : run);
      emit({ name: "agents.setupChanged", data: { run } });
      emit({
        name: "agents.setupOutput",
        data: {
          run: id,
          text,
          ...(action === "signIn" && { link: "https://example.org/sign-in" }),
        },
      });
      if (action === "signIn")
        emit({
          name: "agents.setupStep",
          data: {
            run: id,
            step: 1,
            ask: { kind: "line", question: "Paste the sample code", secret: true },
          },
        });
      if (action === "install") setTimeout(() => finish(id), 1500);
      return ok(run);
    },
    setupInput: async ({ run }) =>
      active.get(run)?.action === "install" ? ok(undefined) : finish(run),
    setupStop: async ({ run }) => finish(run, true),
  };
}
