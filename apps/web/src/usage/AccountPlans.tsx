import { Eye, EyeOff, ChevronRight } from "lucide-react";
import { Button } from "../ui/Button";
import { Dialog, DialogClose } from "../ui/Dialog";
import { useState, useRef } from "react";
import { AgentMark } from "../agent-line/AgentMark";
import { duration, usable } from "./LimitStop";
import { agentColor, agentName, planName, windowName, type Plan } from "./dashboard";
const date = new Intl.DateTimeFormat(undefined, {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  timeZoneName: "short",
});
function exact(at: number | null) {
  return usable(at) ? date.format(at) : "—";
}
type Credit = NonNullable<Plan["limits"]["credits"]>[number];
const names = { session: "5h", weekly: "Weekly", fable: "Fable", full: "Full" };
function credits({ limits, agent }: Plan, now: number) {
  const groups = new Map<Credit["kind"], Map<number | null, number>>();
  const grants =
    limits.credits ??
    (agent !== "claudecode" && limits.banked
      ? [{ kind: "full" as const, expiresAt: null, count: limits.banked }]
      : []);
  for (const { kind, expiresAt, count } of grants) {
    if (expiresAt !== null && expiresAt <= now) continue;
    const batches = groups.get(kind) ?? new Map<number | null, number>();
    batches.set(expiresAt, (batches.get(expiresAt) ?? 0) + count);
    groups.set(kind, batches);
  }
  return (["session", "weekly", "fable", "full"] as const).flatMap((kind) => {
    const group = groups.get(kind);
    if (!group) return [];
    const batches = [...group].sort(([a], [b]) => (a ?? Infinity) - (b ?? Infinity));
    const count = batches.reduce((n, [, amount]) => n + amount, 0);
    return [{ kind, count, batches }];
  });
}
function creditLabel(kind: Credit["kind"], count: number) {
  return (
    count +
    " " +
    (kind === "full" ? "" : (kind === "weekly" ? "weekly" : names[kind]) + " ") +
    "reset" +
    (count === 1 ? "" : "s")
  );
}
type Spend = (plan: Plan) => Promise<string>;
const claudeUsage = "https://claude.ai/settings/usage";
function ResetAction({
  plan,
  title,
  children,
  onSpend,
  blocked,
}: {
  plan: Plan;
  title: string;
  children: React.ReactNode;
  onSpend?: (plan: Plan) => Promise<void>;
  blocked?: boolean;
}) {
  const [snapshot, show] = useState<Plan["reading"]>();
  const cancel = useRef<HTMLButtonElement>(null);
  const open = !!snapshot && snapshot === plan.reading && !blocked;
  return (
    <Dialog
      trigger={
        <button className="usage-action" disabled={!plan.current || blocked}>
          Reset
        </button>
      }
      title={title}
      description={
        onSpend
          ? "Use one " +
            agentName(plan.agent) +
            " reset on " +
            plan.reading.name +
            "? This cannot be undone."
          : "Check the available resets and confirm your choice in Claude. Opening the page uses no credit."
      }
      open={open}
      onOpenChange={(next) => show(next ? plan.reading : undefined)}
      initialFocus={cancel}
      footer={
        <>
          <DialogClose>
            <Button ref={cancel}>Cancel</Button>
          </DialogClose>
          {onSpend ? (
            <Button
              variant="primary"
              disabled={!open}
              onClick={() => {
                if (!open) return;
                show(undefined);
                void onSpend(plan);
              }}
            >
              Confirm reset
            </Button>
          ) : (
            <a
              className="usage-action"
              href={claudeUsage}
              target="_blank"
              rel="noreferrer"
              onClick={() => show(undefined)}
            >
              Continue to Claude ↗
            </a>
          )}
        </>
      }
    >
      {children}
    </Dialog>
  );
}

function ClaudeResets({ plan, now }: { plan: Plan; now: number }) {
  const available = credits(plan, now);
  const recorded = plan.limits.creditsRecordedAt;
  const windows = plan.limits.windows.filter((w) => w.percentUsed !== null);
  const session = windows.find((w) => w.lengthMs === 18000000);
  const weekly = windows.find((w) => w.lengthMs === 604800000 && !w.scope);
  const fable = windows.find((w) => w.lengthMs === 604800000 && w.scope === "Fable");
  const options = plan.limits.credits
    ? available.map((c) => c.kind)
    : (["session", "weekly", "fable"] as const).filter(
        (kind) => ({ session, weekly, fable })[kind],
      );
  if (!options.length || plan.limits.banked === 0) return null;
  return (
    <>
      <h3>{plan.limits.credits ? "Reset credits" : "Limit resets"}</h3>
      {recorded && <small>Recorded {exact(recorded)} · Estimated expiry times</small>}
      {options.map((kind) => {
        const label = names[kind];
        const grant = available.find((c) => c.kind === kind);
        const w = { session, weekly, fable, full: undefined }[kind];
        const changes = w ? [{ window: w, restored: w.percentUsed! }] : [];
        if (w && w === fable) {
          if (session) changes.push({ window: session, restored: session.percentUsed! });
          if (weekly && w.weeklyShare !== undefined)
            changes.push({ window: weekly, restored: w.weeklyShare });
        }
        return (
          <div key={kind} className="usage-entry">
            <div>
              <span>{grant ? creditLabel(kind, grant.count) : label + " reset"}</span>
              {grant?.batches.map(
                ([expiry, count]) =>
                  usable(expiry) && (
                    <small className="block" key={expiry}>
                      {grant.batches.length > 1 ? count + " × " : ""}Expires in{" "}
                      {recorded ? "≈ " : ""}
                      {duration(expiry - now)} · {exact(expiry)}
                    </small>
                  ),
              )}
            </div>
            <ResetAction plan={plan} title={label + " reset in Claude"}>
              {changes.map(({ window, restored }) => {
                const left = 100 - window.percentUsed!;
                return (
                  <div key={window.id}>
                    {windowName(plan.agent, window)} · {Math.round(left * 10) / 10}% →{" "}
                    {Math.round(Math.min(100, left + restored) * 10) / 10}% left
                  </div>
                );
              })}
              {w && w === fable && weekly && w.weeklyShare === undefined && (
                <div>Weekly usage also drops by Fable’s share.</div>
              )}
            </ResetAction>
          </div>
        );
      })}
    </>
  );
}

function AccountDetail({ plan, now, onSpend }: { plan: Plan; now: number; onSpend: Spend }) {
  const [visible, setVisible] = useState(false);
  const locked = useRef(false);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<string>();
  const [attempt, setAttempt] = useState<number>();
  async function spend(target: Plan) {
    if (locked.current) return;
    locked.current = true;
    setPending(true);
    setAttempt(target.at);
    setNotice(undefined);
    try {
      setNotice(await onSpend(target));
    } catch (error) {
      setNotice(
        (error instanceof Error ? error.message + " " : "") +
          "Check the balance before trying again.",
      );
    } finally {
      locked.current = false;
      setPending(false);
    }
  }
  const { agent, limits } = plan;
  const account = limits.account?.label;
  const available = credits(plan, now);
  return (
    <article className="usage-detail">
      <div className="flex flex-wrap items-center gap-2">
        <AgentMark agent={agent} />
        <strong>{agentName(agent)}</strong>
        <small
          className="capitalize"
          title={
            agent === "copilot" && limits.plan ? "Estimated from monthly AI credits" : undefined
          }
        >
          {planName(agent, limits.plan)}
        </small>
        <small className="ml-auto">{plan.names.join(", ")}</small>
      </div>
      {account && (
        <button
          type="button"
          className="mt-2 flex items-center gap-2 text-muted"
          aria-label={visible ? "Hide account" : "Reveal account"}
          onClick={() => setVisible(!visible)}
        >
          {visible ? (
            <>
              <span className="break-all">{account}</span>
              <EyeOff size={15} />
            </>
          ) : (
            <>
              <span aria-hidden className="blur-xs select-none">
                user@example.com
              </span>
              <Eye size={15} />
            </>
          )}
        </button>
      )}
      {limits.windows.some((w) => usable(w.resetsAt)) && (
        <>
          <h3>Automatic resets</h3>
          {limits.windows
            .filter((w) => usable(w.resetsAt))
            .map((w) => (
              <div key={w.id} className="usage-entry">
                <span>{windowName(agent, w)}</span>
                <time>{exact(w.resetsAt)}</time>
              </div>
            ))}
        </>
      )}
      {agent === "claudecode" && <ClaudeResets plan={plan} now={now} />}
      {agent !== "claudecode" && available.length > 0 && (
        <>
          <h3>Reset credits</h3>
          {available.map(({ kind, count, batches }) => (
            <div key={kind} className="usage-entry">
              <span>{creditLabel(kind, count)}</span>
              {batches.map(
                ([expiry, n]) =>
                  usable(expiry) && (
                    <small key={expiry}>
                      {batches.length > 1 ? n + " × " : ""}Expires {exact(expiry)}
                    </small>
                  ),
              )}
            </div>
          ))}
          {plan.reading.entry.spendReset && (
            <div className="usage-entry">
              <ResetAction
                plan={plan}
                title={"Reset " + agentName(agent) + " limits?"}
                onSpend={spend}
                blocked={pending || attempt === plan.at || !limits.account || !limits.banked}
              >
                {limits.windows
                  .filter((w) => w.percentUsed !== null)
                  .map((w) => (
                    <div key={w.id}>
                      {windowName(agent, w)} · {Math.round((100 - w.percentUsed!) * 10) / 10}% →
                      100% left
                    </div>
                  ))}
                <div>
                  Credits {limits.banked} → {(limits.banked ?? 1) - 1}
                </div>
              </ResetAction>
            </div>
          )}
        </>
      )}
      {(pending || notice) && <small role="status">{pending ? "Reset pending…" : notice}</small>}
    </article>
  );
}
export function AccountPlans({
  plans,
  now,
  onSpend,
}: {
  plans: Plan[];
  now: number;
  onSpend: Spend;
}) {
  const [key, select] = useState<string>();
  const chosen = plans.find((p) => p.key === key) ?? plans[0];
  if (!chosen) return null;
  return (
    <>
      <div className="usage-plans">
        {plans.map((plan) => {
          const { agent, limits } = plan;
          const groups = credits(plan, now);
          const balance = groups.reduce((sum, c) => sum + c.count, 0);
          return (
            <div key={plan.key} className="relative flex min-w-0">
              <button
                aria-pressed={plan === chosen}
                onClick={() => select(plan.key)}
                className="usage-plan w-full"
              >
                <span className="flex items-center gap-2">
                  <AgentMark agent={agent} />
                  <strong>{agentName(agent)}</strong>
                  <small
                    className="capitalize"
                    title={
                      agent === "copilot" && limits.plan
                        ? "Estimated from monthly AI credits"
                        : undefined
                    }
                  >
                    {planName(agent, limits.plan)}
                  </small>
                  <ChevronRight size={14} className="ml-auto" />
                </span>
                {limits.windows.map((w) => {
                  const left =
                    w.percentUsed === null ? null : Math.round((100 - w.percentUsed) * 10) / 10;
                  return (
                    <span key={w.id} className="mt-3 block">
                      <span className="flex flex-wrap items-center gap-2">
                        <span>{windowName(agent, w)}</span>
                        <small className="ml-auto" title={exact(w.resetsAt)}>
                          {usable(w.resetsAt) && w.resetsAt > now
                            ? "↻ " + duration(w.resetsAt - now)
                            : null}
                        </small>
                        {left !== null && (
                          <span
                            style={{ color: left < 15 ? "var(--status-appr-badge-fg)" : undefined }}
                          >
                            {left}% left
                          </span>
                        )}
                      </span>
                      {left !== null && (
                        <span className="usage-track">
                          <span
                            style={{
                              width: left + "%",
                              background: agentColor(agent),
                            }}
                          />
                        </span>
                      )}
                    </span>
                  );
                })}
                <span className="mt-auto flex flex-wrap items-end justify-between gap-2 pt-3">
                  <small>{plan.names.join(", ")}</small>
                  {!plan.current ? (
                    <small>Previous reading</small>
                  ) : balance > 0 ? (
                    <small className="ml-auto flex flex-wrap justify-end gap-x-3">
                      {limits.creditsRecordedAt && (
                        <span title={"Recorded " + exact(limits.creditsRecordedAt)}>Recorded</span>
                      )}
                      {groups.map(({ kind, count }) => (
                        <span key={kind}>{creditLabel(kind, count)}</span>
                      ))}
                    </small>
                  ) : !limits.credits && !!limits.banked ? (
                    <small>{creditLabel("full", limits.banked)}</small>
                  ) : null}
                </span>
              </button>
            </div>
          );
        })}
      </div>
      <AccountDetail key={chosen.key} plan={chosen} now={now} onSpend={onSpend} />
    </>
  );
}
