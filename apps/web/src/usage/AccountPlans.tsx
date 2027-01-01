import type { CustomEntries } from "./custom";
import { Eye, EyeOff } from "lucide-react";
import type { LimitWindow } from "@whaleshark/protocol";
import { Button } from "../ui/Button";
import { Dialog, DialogClose } from "../ui/Dialog";
import { useEffect, useLayoutEffect, useState, useRef } from "react";
import { AgentMark } from "../agent-line/AgentMark";
import { useMinuteClock } from "../sessions";
import { cx } from "../ui/classes";
import { Bar } from "./Bar";
import { duration, usable } from "./LimitStop";
import "./workspace.css";
import { planName, windowName, type Plan } from "./dashboard";
import { plansLook, useAgentNames } from "./looks";
import { isLow, leftOf } from "./tightest";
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
  const handles = new Map<Credit["kind"], { handle: string; expiresAt: number | null }>();
  const grants =
    limits.credits ??
    (agent !== "claudecode" && limits.banked
      ? [{ kind: "full" as const, expiresAt: null, count: limits.banked }]
      : []);
  for (const { kind, expiresAt, count, handle } of grants) {
    if (expiresAt !== null && expiresAt <= now) continue;
    const first = handles.get(kind);
    if (handle && (!first || (expiresAt ?? Infinity) < (first.expiresAt ?? Infinity)))
      handles.set(kind, { handle, expiresAt });
    const batches = groups.get(kind) ?? new Map<number | null, number>();
    batches.set(expiresAt, (batches.get(expiresAt) ?? 0) + count);
    groups.set(kind, batches);
  }
  return (["session", "weekly", "fable", "full"] as const).flatMap((kind) => {
    const group = groups.get(kind);
    if (!group) return [];
    const batches = [...group].sort(([a], [b]) => (a ?? Infinity) - (b ?? Infinity));
    const count = batches.reduce((n, [, amount]) => n + amount, 0);
    return [{ kind, count, batches, handle: handles.get(kind)?.handle }];
  });
}
function creditName(kind: Credit["kind"], capital = false) {
  const name = kind === "full" ? "full" : kind === "weekly" ? "weekly" : names[kind];
  return capital ? name[0]!.toUpperCase() + name.slice(1) : name;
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
const entryLook = "mt-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1";
type Spend = (plan: Plan, handle?: string) => Promise<string>;
function ResetAction({
  plan,
  title,
  label = "Reset",
  kind = "",
  children,
  onSpend,
  blocked,
}: {
  plan: Plan;
  title: string;
  label?: string;
  kind?: string;
  children: React.ReactNode;
  onSpend: (plan: Plan) => Promise<void>;
  blocked?: boolean;
}) {
  const nameOf = useAgentNames();
  const [snapshot, show] = useState<Plan["reading"]>();
  const cancel = useRef<HTMLButtonElement>(null);
  const open = !!snapshot && snapshot === plan.reading && !blocked;
  return (
    <Dialog
      trigger={
        <Button size="small" aria-label={label} disabled={!plan.current || blocked}>
          Reset
        </Button>
      }
      title={title}
      description={
        "Use one " +
        nameOf(plan.agent) +
        " " +
        (kind && kind + " ") +
        "reset on " +
        plan.reading.name +
        "? This cannot be undone."
      }
      open={open}
      onOpenChange={(next) => show(next ? plan.reading : undefined)}
      initialFocus={cancel}
      footer={
        <>
          <DialogClose>
            <Button ref={cancel}>Cancel</Button>
          </DialogClose>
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
        </>
      }
    >
      {children}
    </Dialog>
  );
}

const blurMs = 200;

function maskAddress(address: string) {
  return address.replace(/[^@.]/g, "x");
}

function textWidth(text: string, font: string) {
  if (typeof OffscreenCanvas === "undefined") return undefined;
  const context = new OffscreenCanvas(0, 0).getContext("2d");
  if (!context) return undefined;
  context.font = font;
  return Math.ceil(context.measureText(text).width);
}

function AccountLabel({ account }: { account: string }) {
  const [visible, setVisible] = useState(false);
  const [masked, setMasked] = useState(true);
  const [width, setWidth] = useState<number>();
  const label = useRef<HTMLSpanElement>(null);
  const maskTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(maskTimer.current), []);
  useLayoutEffect(() => {
    if (label.current) setWidth(textWidth(account, getComputedStyle(label.current).font));
  }, [account]);
  function toggle() {
    clearTimeout(maskTimer.current);
    if (visible) maskTimer.current = setTimeout(() => setMasked(true), blurMs);
    else setMasked(false);
    setVisible(!visible);
  }
  return (
    <button
      type="button"
      className="mt-2 flex max-w-full items-center gap-2 text-muted"
      aria-label={visible ? "Hide account" : "Reveal account"}
      onClick={toggle}
    >
      <span
        ref={label}
        aria-hidden={!visible}
        style={{ transitionDuration: blurMs + "ms", width: masked ? width : undefined }}
        className={
          "max-w-full transition-[filter] motion-reduce:transition-none " +
          (masked ? "inline-block overflow-hidden whitespace-nowrap " : "break-all ") +
          (visible ? "blur-none" : "blur-xs select-none")
        }
      >
        {masked ? maskAddress(account) : account}
      </span>
      {visible ? <EyeOff size={15} /> : <Eye size={15} />}
    </button>
  );
}

function AccountDetail({ plan, now, onSpend }: { plan: Plan; now: number; onSpend: Spend }) {
  const nameOf = useAgentNames();
  const locked = useRef(false);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<string>();
  const [attempt, setAttempt] = useState<number>();
  async function spend(target: Plan, handle?: string) {
    if (locked.current) return;
    locked.current = true;
    setPending(true);
    setAttempt(target.at);
    setNotice(undefined);
    try {
      setNotice(await onSpend(target, handle));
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
  const blocked = pending || attempt === plan.at || !limits.account;
  const chosen = available.some((c) => c.handle);
  const resets = limits.windows.filter((w) => usable(w.resetsAt));
  return (
    <article className="border-t border-line pt-6">
      <div className="flex flex-wrap items-center gap-2">
        <AgentMark agent={agent} />
        <h2 className="text-title">{nameOf(agent)}</h2>
        <PlanName plan={plan} />
        <span className="text-small text-muted @xl:ml-auto">{plan.names.join(", ")}</span>
      </div>
      {account && <AccountLabel account={account} />}
      <div className="mt-6 grid grid-cols-1 gap-x-12 gap-y-6 @3xl:grid-cols-2">
        {resets.length > 0 && (
          <section className="min-w-0">
            <h3 className="font-semibold">Automatic resets</h3>
            {resets.map((w) => (
              <div key={w.id} className={entryLook}>
                <span>{windowName(agent, w)}</span>
                <time className="text-muted">{exact(w.resetsAt)}</time>
              </div>
            ))}
          </section>
        )}
        {available.length > 0 && (
          <section className="min-w-0">
            <h3 className="font-semibold">Reset credits</h3>
            {available.map(({ kind, count, batches, handle }) => (
              <div key={kind} className="usage-credit mt-3">
                <span>{creditLabel(kind, count)}</span>
                {batches.map(
                  ([expiry, n]) =>
                    usable(expiry) && (
                      <small key={expiry} className="text-small text-muted">
                        {batches.length > 1 ? n + " × " : ""}Expires in {duration(expiry - now)} ·{" "}
                        {exact(expiry)}
                      </small>
                    ),
                )}
                {plan.reading.entry.spendReset && handle && (
                  <ResetAction
                    plan={plan}
                    title={"Use a " + creditName(kind) + " reset?"}
                    label={"Reset with a " + creditName(kind) + " reset"}
                    kind={creditName(kind)}
                    onSpend={(target) => spend(target, handle)}
                    blocked={blocked}
                  >
                    <div>
                      {creditName(kind, true)} resets {count} → {count - 1}
                    </div>
                  </ResetAction>
                )}
              </div>
            ))}
            {plan.reading.entry.spendReset && !chosen && (
              <div className="mt-3">
                <ResetAction
                  plan={plan}
                  title={"Reset " + nameOf(agent) + " limits?"}
                  onSpend={spend}
                  blocked={blocked || !limits.banked}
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
          </section>
        )}
      </div>
      {(pending || notice) && (
        <p role="status" className="mt-4 text-small text-muted">
          {pending ? "Reset pending…" : notice}
        </p>
      )}
    </article>
  );
}

function PlanName({ plan: { agent, limits } }: { plan: Plan }) {
  return (
    <span
      className="text-small text-muted capitalize"
      title={agent === "copilot" && limits.plan ? "Estimated from monthly AI credits" : undefined}
    >
      {planName(agent, limits.plan)}
    </span>
  );
}

function WindowLeft({
  agent,
  window: w,
  now,
}: {
  agent?: string;
  window: LimitWindow;
  now: number;
}) {
  const left = leftOf(w);
  return (
    <span className="block">
      <span className="flex flex-wrap items-center gap-2">
        <span>{agent ? windowName(agent, w) : w.label}</span>
        <span className="ml-auto text-small text-muted" title={exact(w.resetsAt)}>
          {usable(w.resetsAt) && w.resetsAt > now ? "↻ " + duration(w.resetsAt - now) : null}
        </span>
        {left !== null && (
          <span className={cx("font-medium", isLow(left) && "text-appr-badge-fg")}>
            {left}% left
          </span>
        )}
      </span>
      {left !== null && <Bar share={left / 100} agent={agent} />}
    </span>
  );
}

function PlanCard({
  plan,
  now,
  chosen,
  onChoose,
}: {
  plan: Plan;
  now: number;
  chosen: boolean;
  onChoose: () => void;
}) {
  const nameOf = useAgentNames();
  const { agent, limits } = plan;
  const groups = credits(plan, now);
  const balance = groups.reduce((sum, c) => sum + c.count, 0);
  return (
    <button
      type="button"
      aria-pressed={chosen}
      onClick={onChoose}
      className={cx(
        "flex min-w-0 flex-col gap-3.5 rounded-card border p-4 text-left transition-colors",
        chosen ? "border-line-strong bg-fill" : "border-line hover:bg-hover",
      )}
    >
      <span className="flex items-center gap-2">
        <AgentMark agent={agent} />
        <strong className="font-semibold">{nameOf(agent)}</strong>
        <PlanName plan={plan} />
      </span>
      {limits.windows.map((w) => (
        <WindowLeft key={w.id} agent={agent} window={w} now={now} />
      ))}
      <span className="mt-auto flex flex-wrap items-end justify-between gap-2 text-small text-muted">
        <span>{plan.names.join(", ")}</span>
        {!plan.current ? (
          <span>Previous reading</span>
        ) : balance > 0 ? (
          <span className="ml-auto flex flex-wrap justify-end gap-x-3">
            {groups.map(({ kind, count }) => (
              <span key={kind}>{creditLabel(kind, count)}</span>
            ))}
          </span>
        ) : !limits.credits && !!limits.banked ? (
          <span>{creditLabel("full", limits.banked)}</span>
        ) : null}
      </span>
    </button>
  );
}

function CustomCards({ entries, now }: { entries: CustomEntries; now: number }) {
  return entries.map(({ machine, reading, error }) => {
    const warning = error ?? reading?.message;
    const age = reading?.readAt == null ? "" : duration(Math.max(0, now - reading.readAt));
    if (!reading?.accounts.length)
      return warning ? (
        <p key={machine.id} role="alert" className="text-error">
          {machine.name} · {reading?.name ?? "Custom limits"} · {warning}
        </p>
      ) : null;
    return reading.accounts.map((account) => (
      <article
        key={JSON.stringify([machine.id, reading.name, account.id])}
        className="flex min-w-0 flex-col gap-3.5 rounded-card border border-line p-4 wrap-anywhere"
      >
        <h2 className="font-semibold">
          {reading.name} · {account.label}
        </h2>
        {account.windows.map((window) => (
          <WindowLeft
            key={window.id}
            now={now}
            window={{ ...window, lengthMs: null, scope: null }}
          />
        ))}
        {warning && (
          <p role="alert" className="text-small text-error">
            {warning} Last read {age ? age + " ago" : "just now"}.
          </p>
        )}
        <span className="mt-auto text-small text-muted">{machine.name}</span>
      </article>
    ));
  });
}

export default function AccountPlans({
  plans,
  custom,
  onSpend,
}: {
  plans: Plan[];
  custom: CustomEntries;
  onSpend: Spend;
}) {
  const now = useMinuteClock();
  const [key, select] = useState(plans[0]?.key);
  const chosen = plans.find((p) => p.key === key) ?? plans[0];

  return (
    <div className="grid grid-cols-1 gap-6">
      <div className={plansLook}>
        {plans.map((plan) => (
          <PlanCard
            key={plan.key}
            plan={plan}
            now={now}
            chosen={plan === chosen}
            onChoose={() => select(plan.key)}
          />
        ))}
        <CustomCards entries={custom} now={now} />
      </div>
      {chosen && <AccountDetail key={chosen.key} plan={chosen} now={now} onSpend={onSpend} />}
    </div>
  );
}
