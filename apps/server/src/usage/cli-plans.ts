import { z } from "zod";
import type { AcpCommand } from "../acp-hooks.ts";
import { planAccount } from "./identity.ts";
const week = 604800000;
function time(value: string | undefined) {
  const at = value ? Date.parse(value) : NaN;
  return Number.isSafeInteger(at) && at >= 0 ? at : null;
}
export async function grokPlan(run: AcpCommand) {
  const reply = z
    .object({
      plan: z.string().optional(),
      period: z.string(),
      usedPercent: z.number(),
      resetsAt: z.string().nullish(),
    })
    .parse(JSON.parse(await run(["usage", "--json"])));
  const profile = await run(["whoami", "--format", "json"])
    .then(
      (s) =>
        z
          .object({
            isAuthenticated: z.literal(true),
            userInfo: z.object({
              email: z.string().optional(),
              userId: z.union([z.string(), z.number()]).optional(),
            }),
          })
          .parse(JSON.parse(s)).userInfo,
    )
    .catch(() => undefined);
  return {
    ...planAccount(profile?.email, profile?.userId?.toString()),
    plan: reply.plan ?? null,
    banked: null,
    windows: [
      {
        id: "credits",
        label:
          reply.period === "weekly"
            ? "Weekly credits"
            : reply.period === "monthly"
              ? "Monthly credits"
              : "Credits",
        scope: null,
        lengthMs: reply.period === "weekly" ? week : null,
        percentUsed: reply.usedPercent,
        resetsAt: time(reply.resetsAt ?? undefined),
      },
    ],
  };
}
const group = z.object({
  name: z.string(),
  buckets: z.array(
    z.object({
      window: z.string().optional(),
      remaining_fraction: z.number().min(0).max(1),
      reset_time: z.string().optional(),
    }),
  ),
});
export async function antigravityPlan(run: AcpCommand) {
  const reply = z
    .object({
      status: z.literal("SUCCESS"),
      command: z.object({ data: z.object({ groups: z.array(group) }) }),
    })
    .parse(JSON.parse(await run(["usage", "--json"])));
  const status = await run(["login", "--status"]).catch(() => "");
  const email = /Signed in as ([^\s@]+@[^\s@]+)/u.exec(status)?.[1];
  return {
    ...planAccount(email),
    plan: null,
    banked: null,
    windows: reply.command.data.groups.flatMap(({ name, buckets }, i) =>
      buckets.map((bucket, j) => ({
        id: "group-" + i + "-" + j,
        label: bucket.window === "weekly" ? "Weekly" : (bucket.window ?? "Quota"),
        scope: name.replace(/ models$/iu, "").replace("Claude and GPT", "Claude & GPT"),
        lengthMs: bucket.window === "weekly" ? week : bucket.window === "5h" ? 18000000 : null,
        percentUsed: (1 - bucket.remaining_fraction) * 100,
        resetsAt: time(bucket.reset_time),
      })),
    ),
  };
}
