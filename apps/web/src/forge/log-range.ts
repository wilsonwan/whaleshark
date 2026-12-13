import { failed, ok } from "../sessions/project-actions";
import type { ForgeSource, Reply } from "./source";

export type LogPage = Reply<"log">;
export async function extendLog(
  forge: ForgeSource,
  job: string,
  page: LogPage,
  earlier: boolean,
  active: () => boolean,
) {
  const first = page.lines[0]!.line;
  const last = page.lines.at(-1)!.line;
  let from = earlier ? Math.max(1, first - 1000) : last + 1;
  const end = earlier ? first : Math.min(page.total + 1, from + 1000);
  const added: LogPage["lines"] = [];
  while (from < end) {
    const reply = await forge.log({ job, from, count: end - from });
    if (!reply.ok) return reply;
    if (!active()) return failed<LogPage>("The log changed.");
    const value = reply.value;
    if (
      value.dropped !== page.dropped ||
      !value.lines.length ||
      value.lines.length > end - from ||
      value.lines.some((l, i) => l.line !== from + i)
    )
      return failed<LogPage>("Could not continue this range. Refresh the log.");
    added.push(...value.lines);
    from += value.lines.length;
    if (!earlier || from === end) {
      const lines = earlier
        ? added.concat(page.lines).slice(0, 10000)
        : page.lines.concat(added).slice(-10000);
      return ok({ ...value, lines });
    }
  }
  return ok(page);
}
