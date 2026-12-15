import { Eye, EyeOff, ChevronRight } from "lucide-react";
import { useState } from "react";
import { AgentMark } from "../agent-line/AgentMark";
import { duration, usable } from "./LimitStop";
import { agentColor, agentName, windowName, type Plan } from "./dashboard";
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
function credits({ limits }: Plan, now: number) {
  return (
    limits.credits
      ?.filter((c) => c.expiresAt === null || c.expiresAt > now)
      .sort((a, b) => (a.expiresAt ?? Infinity) - (b.expiresAt ?? Infinity)) ??
    (limits.banked ? [{ kind: "full" as const, count: limits.banked, expiresAt: null }] : [])
  );
}
function ClaudeResets({ plan }: { plan: Plan }) {
  const [selected, select] = useState<string>();
  const windows = plan.limits.windows.filter((w) => w.percentUsed !== null);
  const session = windows.find((w) => w.lengthMs === 18000000);
  const weekly = windows.find((w) => w.lengthMs === 604800000 && !w.scope);
  const fable = windows.find((w) => w.lengthMs === 604800000 && w.scope === "Fable");
  const options = [session, weekly, fable].filter((w) => w !== undefined);
  if (!options.length) return null;
  return (
    <>
      <h3>Reset previews</h3>
      {options.map((w) => {
        const open = selected === w.id;
        const changes = [{ window: w, restored: w.percentUsed! }];
        if (w === fable) {
          if (session) changes.push({ window: session, restored: session.percentUsed! });
          if (weekly && w.weeklyShare !== undefined)
            changes.push({ window: weekly, restored: w.weeklyShare });
        }
        return (
          <div key={w.id}>
            <div className="usage-entry">
              <span>{w === session ? "5h" : w === weekly ? "Weekly" : "Fable"} reset</span>
              <button
                className="usage-action"
                disabled={!plan.current}
                aria-expanded={open}
                onClick={() => select(open ? undefined : w.id)}
              >
                {open ? "Close" : "Dry run"}
              </button>
            </div>
            {open && (
              <div role="status" className="mt-2 rounded-lg bg-hover p-3">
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
                <small className="block">Preview only. Reset availability is unknown.</small>
              </div>
            )}
          </div>
        );
      })}
    </>
  );
}

function AccountDetail({ plan, now }: { plan: Plan; now: number }) {
  const [visible, setVisible] = useState(false);
  const [simulation, setSimulation] = useState<string>();
  const { agent, limits } = plan;
  const account = limits.account?.label;
  const available = credits(plan, now);
  return (
    <article className="usage-detail">
      <div className="flex flex-wrap items-center gap-2">
        <AgentMark agent={agent} />
        <strong>{agentName(agent)}</strong>
        <small className="capitalize">
          {limits.plan === agentName(agent) ? null : limits.plan}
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
      {agent === "claudecode" && !available.length && <ClaudeResets plan={plan} />}
      {available.length > 0 && <h3>Reset credits</h3>}
      {available.map(({ kind, count, expiresAt }, i) => {
        const id = JSON.stringify([kind, expiresAt, i]);
        const affected = limits.windows.filter(
          (w) =>
            kind === "full" ||
            (kind === "weekly" ? w.lengthMs === 604800000 && !w.scope : w.lengthMs === 18000000),
        );
        return (
          <div key={id}>
            <div className="usage-entry">
              <div>
                <span className="capitalize">{kind}</span> reset × {count}
                {usable(expiresAt) && <small className="block">Expires {exact(expiresAt)}</small>}
              </div>
              <button
                className="usage-action"
                disabled={!plan.current}
                aria-expanded={simulation === id}
                onClick={() => setSimulation(simulation === id ? undefined : id)}
              >
                {simulation === id ? "Close" : "Dry run"}
              </button>
            </div>
            {simulation === id && (
              <div role="status" className="mt-2 rounded-lg bg-hover p-3">
                {affected
                  .filter((w) => w.percentUsed !== null)
                  .map((w) => (
                    <div key={w.id}>
                      {windowName(agent, w)} · {Math.round((100 - w.percentUsed!) * 10) / 10}% →
                      100% left
                    </div>
                  ))}
                Credits {count} → {count - 1}
                <small className="block">Preview only. No credit used.</small>
              </div>
            )}
          </div>
        );
      })}
    </article>
  );
}
export function AccountPlans({ plans, now }: { plans: Plan[]; now: number }) {
  const [key, select] = useState<string>();
  const chosen = plans.find((p) => p.key === key) ?? plans[0];
  if (!chosen) return null;
  return (
    <>
      <div className="usage-plans">
        {plans.map((plan) => {
          const { agent, limits } = plan;
          const balance = credits(plan, now).reduce((sum, c) => sum + c.count, 0);
          return (
            <button
              key={plan.key}
              aria-pressed={plan === chosen}
              onClick={() => select(plan.key)}
              className="usage-plan"
            >
              <span className="flex items-center gap-2">
                <AgentMark agent={agent} />
                <strong>{agentName(agent)}</strong>
                <small className="capitalize">
                  {limits.plan === agentName(agent) ? null : limits.plan}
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
                <small>{plan.names.join(", ")}</small>
                {!plan.current ? (
                  <small>Previous reading</small>
                ) : balance > 0 ? (
                  <small>
                    {balance} reset{balance === 1 ? "" : "s"}
                  </small>
                ) : null}
              </span>
            </button>
          );
        })}
      </div>
      <AccountDetail key={chosen.key} plan={chosen} now={now} />
    </>
  );
}
