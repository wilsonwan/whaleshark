import { methods } from "@whaleshark/protocol";
import type { MachineServers, Machines } from "../ssh/machines";
import { requestTimeoutMs, type RequestOutcome } from "../server-connection";
import { authorization } from "./authorization";
import { listen } from "./receiver";

export interface Browser {
  confirm(issuer: string, tokenEndpoint: string, signal: AbortSignal): Promise<boolean>;
  open(url: string): Promise<void>;
}

const attemptMs = 600_000;
const refusals = [
  "unknown_method",
  "invalid_params",
  "not_found",
  "unsupported",
  "conflict",
  "limit_reached",
  "timed_out",
  "authentication_failed",
] as const;
type Outcome =
  | (typeof refusals)[number]
  | "not_connected"
  | "connection_lost"
  | "cancelled"
  | "issuer_missing"
  | "signed_in"
  | "failed";
type Stop = (outcome: Outcome) => void;
type Progress = "starting" | "confirming" | "waiting" | "exchanging";

function failure(reply: Exclude<RequestOutcome, { outcome: "result" }>): Outcome {
  if (reply.outcome === "failure") return reply.reason === "timeout" ? "timed_out" : reply.reason;
  return refusals.find((code) => code === reply.code) ?? "failed";
}

async function cancelRemote(
  links: Pick<MachineServers, "request">,
  machine: string,
  connection: number,
  server: string,
  deadline: number,
) {
  const controller = new AbortController();
  const remaining = deadline - performance.now();
  const timer =
    remaining > 0 && remaining < requestTimeoutMs
      ? setTimeout(() => controller.abort(), remaining)
      : undefined;
  try {
    const reply = links.request(
      "mcp.signInCancel",
      { server },
      { signal: controller.signal },
      machine,
      connection,
    );
    if (remaining <= 0) controller.abort();
    await reply;
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

export function signIns(
  machines: Pick<Machines, "list" | "onChange">,
  links: Pick<MachineServers, "request">,
  browser: Browser,
) {
  const pending = new Map<string, Stop>();

  function target(machine: string) {
    const link = machines.list().find((item) => item.id === machine);
    if (link?.active && link.state.state === "connected" && link.state.machine === machine)
      return { route: link.route, connection: link.state.connection };
  }

  function start(
    machine: string,
    server: string,
    currentPage: () => boolean,
    progress: (stage: Progress) => void,
  ): Promise<Outcome | undefined> {
    const key = machine + "/" + server;
    if (pending.has(key)) return Promise.resolve("conflict");
    if (pending.size >= 4) return Promise.resolve("limit_reached");
    const pinned = target(machine);
    if (!pinned) return Promise.resolve("not_connected");
    const { route, connection } = pinned;
    const deadline = performance.now() + attemptMs;
    const controller = new AbortController();
    const { signal } = controller;
    let needsCancel = false;
    const connected = () => {
      const now = target(machine);
      return now?.route === route && now.connection === connection;
    };
    return new Promise((resolve) => {
      const timer = setTimeout(() => stop("timed_out"), attemptMs);
      const unsubscribe = machines.onChange(() => check());
      pending.set(key, stop);

      function stop(outcome: Outcome) {
        if (signal.aborted) return;
        pending.delete(key);
        clearTimeout(timer);
        unsubscribe();
        controller.abort();
        if (!connected()) outcome = "connection_lost";
        else if (needsCancel)
          void cancelRemote(links, machine, connection, server, deadline).catch(() => {});
        resolve(currentPage() ? outcome : undefined);
      }

      function check() {
        if (signal.aborted) return false;
        if (!currentPage()) stop("cancelled");
        else if (!connected()) stop("connection_lost");
        else if (performance.now() >= deadline) stop("timed_out");
        else return true;
        return false;
      }

      function accept(reply: RequestOutcome & { connection?: number }) {
        if (signal.aborted) return;
        if (reply.machine !== machine || reply.connection !== connection) {
          needsCancel = false;
          stop("connection_lost");
          return;
        }
        if (reply.outcome === "result") return check() ? reply.result : undefined;
        if (reply.outcome === "error" && reply.code !== "invalid_result") needsCancel = false;
        if (reply.outcome === "failure" && reply.reason !== "timeout") needsCancel = false;
        if (check()) stop(failure(reply));
        return;
      }

      async function run() {
        progress("starting");
        const receiver = await listen(signal);
        if (!check()) return;
        const { redirect } = receiver;
        if (!methods["mcp.signInStart"].params.safeParse({ server, redirect }).success)
          return stop("failed");
        needsCancel = true;
        const result = accept(
          await links.request(
            "mcp.signInStart",
            { server, redirect },
            { timeoutMs: 135_000, signal },
            machine,
            connection,
          ),
        );
        if (!result) return stop("failed");
        const grant = authorization(result, redirect);
        if (!grant) return stop("failed");
        const { issuer, tokenEndpoint, state, authorizationUrl } = grant;
        if (grant.confirmClientSecret) {
          progress("confirming");
          if (!check()) return;
          const confirmed = await browser.confirm(issuer, tokenEndpoint, signal);
          if (!check()) return;
          if (!confirmed) return stop("cancelled");
        }
        progress("waiting");
        if (!check()) return;
        const returned = receiver.wait(state, issuer, !!grant.issuerExpected);
        await browser.open(authorizationUrl);
        if (!check()) return;
        const response = await returned;
        if (!check()) return;
        if (response && response.state !== state) {
          needsCancel = false;
          return stop("authentication_failed");
        }
        if (response?.issuerMissing) return stop("issuer_missing");
        if (!response?.code) return stop("authentication_failed");
        progress("exchanging");
        if (!check()) return;
        const finish = accept(
          await links.request(
            "mcp.signInFinish",
            { server, code: response.code, state },
            { signal },
            machine,
            connection,
          ),
        );
        if (!finish) return stop("failed");
        needsCancel = false;
        stop(methods["mcp.signInFinish"].result.safeParse(finish).success ? "signed_in" : "failed");
      }
      void run().catch(() => stop("failed"));
    });
  }

  return {
    start,
    cancel(machine: string, server: string) {
      pending.get(machine + "/" + server)?.("cancelled");
    },
    clear() {
      for (const stop of pending.values()) stop("cancelled");
    },
  };
}
