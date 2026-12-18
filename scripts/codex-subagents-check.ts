import { checkModels, CheckFailure } from "./codex-conversation-check.ts";
import type { ClientConnection, TimelineItem } from "../packages/protocol/src/index.ts";
import {
  defaultTiming,
  openSession,
  turnTools,
  type CheckView,
  type Timing,
} from "./claude-code-check.ts";

export function reportedChild(running: TimelineItem | undefined, final: TimelineItem | undefined) {
  return (
    running?.kind === "subagent" &&
    running.status === "running" &&
    final?.kind === "subagent" &&
    final.id === running.id &&
    final.seq === running.seq &&
    final.rev > running.rev &&
    final.status === "done" &&
    !!final.result?.trim()
  );
}

export async function checkSubagents({
  client,
  chosen,
  view,
  project,
  out,
  timing = defaultTiming,
}: {
  client: ClientConnection;
  chosen?: string;
  view: CheckView;
  project: string;
  out: (line: string) => void;
  timing?: Timing;
}) {
  const agent = (await client.call("agents.list", {})).agents.find((a) => a.id === "codex");
  out(
    "Unsupported individual stop. Codex does not guarantee that a stale interrupt will spare a new run.",
  );
  if (agent?.state !== "ready" || !agent.capabilities?.subagents) {
    out("Unverified subagent report. A ready, signed-in Codex with subagent support is required.");
    throw new Error();
  }
  const [choice] = await checkModels(client, chosen, out);
  view.applyEntities((await client.call("directory.subscribe", {})).entities);
  const { project: added } = await client.call("projects.add", { path: project });
  await client.call("projects.setTrust", { project: added.id, trust: "trusted" });
  const session = await openSession(client, view, added.id, "ask", timing, "codex", choice);
  await client.call("sessions.rename", { session, title: "Codex subagent check" });
  const { begin, settledAfter } = turnTools(client, view, session, timing, undefined);
  out("One short turn spends usage and may leave threads in Codex history.");
  const { seq, since } = await begin(
    "subagents",
    "Spawn one subagent with the one-line task 'Reply with only OK, without using tools'. Wait for its report, then reply OK.",
  );
  const settled = settledAfter(seq);
  const running = () =>
    view.itemsAfter(since).find((i) => i.kind === "subagent" && i.status === "running");
  let child: TimelineItem | undefined;
  try {
    await view.waitFor("a running subagent", timing.turnMs, () => {
      child = running();
      return !!child || settled();
    });
    if (!child) throw new Error();
    out("Pass running subagent.");
    await view.waitFor(
      "the parent and child to finish",
      timing.turnMs,
      () => settled() && view.items.get(child!.id)?.kind === "subagent" && !running(),
    );
    if (view.state !== "done" || !reportedChild(child, view.items.get(child.id))) throw new Error();
    out("Pass completed subagent report.");
  } catch {
    if (!child) out("Completed subagent report unverified: no running child was observed");
    throw new CheckFailure(
      child
        ? "expected the same subagent done at a higher revision with a result and the parent done"
        : "expected a running subagent before the parent settled",
    );
  }
}
