import { fields, lostTouch, OpenCodeError, type OpenCodeHttp } from "./opencode-http.ts";
import type { Rule } from "./opencode-permissions.ts";
import type { SessionClock } from "./timeline.ts";

const settleMs = 50;
const maxChecks = 100;

/**
 * Gives every session below `root` the rules, a parent before its children, because OpenCode copies
 * a parent's rules into each session it starts. Returns their ids in that order.
 */
export async function replaceChildRules(
  http: OpenCodeHttp,
  root: string,
  rules: readonly Rule[],
): Promise<string[]> {
  const wanted = JSON.stringify(rules);
  const tree = [root];
  for (const parent of tree) {
    const reply = await http.get(`/session?parentID=${parent}&limit=10000`);
    if (!fields(reply) || !Array.isArray(reply.data)) throw new OpenCodeError(lostTouch);
    for (const row of reply.data as unknown[]) {
      if (!fields(row) || row.parentID !== parent || typeof row.id !== "string") continue;
      if (tree.includes(row.id)) continue;
      if (JSON.stringify(row.permissions) !== wanted)
        await http.patch(`/session/${row.id}`, { permissions: rules });
      tree.push(row.id);
    }
  }
  return tree.slice(1);
}

/**
 * Gives every session below `root` the rules and stops those that run. OpenCode reports a stopped
 * session to its parent, which starts that parent again, so it looks until all stay idle. It stops
 * `root` itself only where such a report started it and `rootIdle` says that it has no turn.
 * Returns whether it stopped any.
 */
export async function stopChildren(
  http: OpenCodeHttp,
  clock: SessionClock,
  root: string,
  rules: readonly Rule[],
  rootIdle: () => boolean,
): Promise<boolean> {
  let stopped = false;
  let quiet = 0;
  for (let check = 0; check < maxChecks; check++) {
    const children = await replaceChildRules(http, root, rules);
    if (!children.length) return stopped;
    const reply = await http.get("/session/active");
    if (!fields(reply) || !fields(reply.data)) throw new OpenCodeError(lostTouch);
    const active = reply.data;
    const running = children.filter((id) => Object.hasOwn(active, id)).reverse();
    for (const id of running) await interrupt(http, id);
    if (stopped && Object.hasOwn(active, root) && rootIdle()) {
      await interrupt(http, root);
      quiet = 0;
    } else quiet = running.length ? 0 : quiet + 1;
    stopped ||= running.length > 0;
    if (!stopped || quiet === 2) return stopped;
    await new Promise<void>((resolve) => clock.setTimeout(resolve, settleMs));
  }
  throw new OpenCodeError(lostTouch);
}

export async function interrupt(http: OpenCodeHttp, session: string) {
  return http.post(`/session/${session}/interrupt?resume=false`, {});
}
