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
function credits({ limits, agent }: Plan, now: number) {
  return (
    limits.credits
      ?.filter((c) => c.expiresAt === null || c.expiresAt > now)
      .sort((a, b) => (a.expiresAt ?? Infinity) - (b.expiresAt ?? Infinity)) ??
    (agent !== "claudecode" && limits.banked
      ? [{ kind: "full" as const, count: limits.banked, expiresAt: null }]
      : [])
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
  const windows = plan.limits.windows.filter((w) => w.percentUsed !== null);
  const session = windows.find((w) => w.lengthMs === 18000000);
  const weekly = windows.find((w) => w.lengthMs === 604800000 && !w.scope);
  const fable = windows.find((w) => w.lengthMs === 604800000 && w.scope === "Fable");
  const options = [session, weekly, fable]
    .filter((w) => w !== undefined)
    .filter(
      (w) =>
        !plan.limits.credits ||
        available.some(
          (c) => c.kind === (w === session ? "session" : w === weekly ? "weekly" : "fable"),
        ),
    );
  if (!options.length || plan.limits.banked === 0) return null;
  return (
    <>
      <h3>Limit resets</h3>
      {options.map((w) => {
        const label = w === session ? "5h" : w === weekly ? "Weekly" : "Fable";
        const changes = [{ window: w, restored: w.percentUsed! }];
        if (w === fable) {
          if (session) changes.push({ window: session, restored: session.percentUsed! });
          if (weekly && w.weeklyShare !== undefined)
            changes.push({ window: weekly, restored: w.weeklyShare });
        }
        return (
          <div key={w.id} className="usage-entry">
            <span>{label} reset</span>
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
              {w === fable && weekly && w.weeklyShare === undefined && (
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
      {available.length > 0 && (
        <>
          <h3>Reset credits</h3>
          {available.map(({ kind, count, expiresAt }, i) => (
            <div className="usage-entry" key={i}>
              <span>
                <span className="capitalize">{kind}</span> reset × {count}
              </span>
              {usable(expiresAt) && <small>Expires {exact(expiresAt)}</small>}
            </div>
          ))}
          {agent === "claudecode" && available.some((c) => c.kind === "full") && (
            <ResetAction plan={plan} title="Full reset in Claude">
              Restore all eligible limits.
            </ResetAction>
          )}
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
          const balance =
            agent === "claudecode" && !limits.credits
              ? limits.banked
              : credits(plan, now).reduce((sum, c) => sum + c.count, 0);
          const checkBalance = agent === "claudecode" && balance === null && plan.current;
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
                <span className="mt-auto flex justify-between gap-2 pt-3">
                  <small className={checkBalance ? "truncate pr-28" : undefined}>
                    {plan.names.join(", ")}
                  </small>
                  {!plan.current ? (
                    <small>Previous reading</small>
                  ) : balance !== null && (balance > 0 || agent === "claudecode") ? (
                    <small>
                      {balance} reset{balance === 1 ? "" : "s"}
                    </small>
                  ) : null}
                </span>
              </button>
              {checkBalance && (
                <a
                  className="absolute bottom-5 right-5 text-small text-muted hover:underline"
                  href={claudeUsage}
                  target="_blank"
                  rel="noreferrer"
                  title="Check available resets in Claude Settings"
                >
                  Check resets ↗
                </a>
              )}
            </div>
          );
        })}
      </div>
      <AccountDetail key={chosen.key} plan={chosen} now={now} onSpend={onSpend} />
    </>
  );
}
