import { showView } from "../history/history";
import { plainText } from "../git/paths";
import { Reports } from "./Reports";
import { useState, useSyncExternalStore } from "react";
import { directorySummary } from "../connection/status";
import { useMinuteClock } from "../sessions/SessionLists";
import { TitleText } from "../sessions/SessionRow";
import {
  useConnection,
  useSource,
  useSourceState,
  type MachineSettings,
  type SourceMachine,
} from "../sessions/data";
import { byLastActivity, type Session } from "../sessions/model";
import { openSession } from "../sessions/open";
import { SettingsGroup, SettingsPageBody, SettingsRow } from "../settings/SettingsGroup";
import { closeSettings, useOverlays } from "../shell/overlays";
import { Button } from "../ui/Button";
import { Switch } from "../ui/Switch";
import { resetTime, waitAction } from "./LimitStop";
import { PlanLimits, ResetButton, type Target } from "./PlanLimits";
import { connectionId, usageOf, useUsage, type Setting, type Usage } from "./usage";

const switches = {
  continueAfterLimit: "Continue after the limit resets",
  snoozeUntilLimit: "Snooze until the limit resets",
};

function LimitSettings({
  usage,
  settings,
  online,
}: {
  usage: Usage;
  settings: MachineSettings | null;
  online: boolean;
}) {
  useUsage(usage);
  return (
    <>
      <p className="px-3 py-2 text-small text-muted">
        Snooze lasts until a known reset. Continuation schedules a fixed message one minute after
        the reset, up to three consecutive automatic turns to avoid an endless loop. Sending a
        message or switching continuation off cancels pending continuation. Both settings can be on
        together.
      </p>
      {(["continueAfterLimit", "snoozeUntilLimit"] as const).map((key: Setting) => {
        const write = usage.writes.get(key);
        const value = settings?.[key];
        return (
          <SettingsRow
            key={key}
            name={switches[key]}
            description={
              value === undefined
                ? "This setting is unavailable on this machine."
                : write === "pending"
                  ? "Saving…"
                  : undefined
            }
            failure={write && write !== "pending" ? plainText(write.message) : null}
            control={(id) => (
              <Switch
                aria-labelledby={id}
                checked={value ?? false}
                disabled={!online || value === undefined || write === "pending"}
                onCheckedChange={(next) => void usage.write(key, next)}
              />
            )}
          />
        );
      })}
    </>
  );
}

function stoppedSessions(sessions: readonly Session[], live: ReadonlyMap<string, Target>) {
  return byLastActivity(
    sessions.filter(
      (session) => session.limitWait && session.archivedAt === null && live.has(session.machine),
    ),
  ).slice(0, 10);
}

function Stopped({
  sessions,
  live,
  now,
}: {
  sessions: readonly Session[];
  live: ReadonlyMap<string, Target>;
  now: number;
}) {
  const stopped = stoppedSessions(sessions, live);
  if (!stopped.length) return null;
  return (
    <SettingsGroup title="Stopped sessions">
      {stopped.map((session) => {
        const target = live.get(session.machine)!;
        const wait = session.limitWait!;
        return (
          <div key={session.id} className="flex flex-col items-start gap-2 px-3 py-2 wrap-anywhere">
            <Button
              onClick={() => {
                const source = target.usage.source;
                const current = source.getState()?.sessions.find((row) => row.id === session.id);
                if (current?.limitWait && current.archivedAt === null) {
                  closeSettings();
                  openSession(source, current);
                }
              }}
            >
              <TitleText title={plainText(session.title)} />
            </Button>
            <p>
              {plainText(session.agentName)} · {target.name}
            </p>
            <p>
              {resetTime(wait.resetsAt, now)} {waitAction(wait.action)}
            </p>
            <ResetButton target={{ ...target, session: session.id }} id={session.agent} />
          </div>
        );
      })}
    </SettingsGroup>
  );
}

function subscribeVisibility(listener: () => void) {
  document.addEventListener("visibilitychange", listener);
  return () => document.removeEventListener("visibilitychange", listener);
}

export function UsagePage() {
  const { settings } = useOverlays();
  const visible = useSyncExternalStore(subscribeVisibility, () => !document.hidden);
  return visible && settings === "usage" ? <VisibleUsage /> : null;
}

function VisibleUsage() {
  const source = useSource();
  const state = useSourceState();
  const connection = useConnection();
  const now = useMinuteClock();
  const [refresh, setRefresh] = useState(0);
  if (!state) return <p role="status">Loading machines…</p>;
  const single = connection.source === "sample" ? "local" : connection.state.machine;
  const machines: readonly SourceMachine[] =
    state.filter === undefined && single
      ? [
          {
            id: single,
            name: connection.source === "sample" ? "This computer" : (connection.machine ?? single),
            kind: single === "local" ? "local" : "ssh",
            active: true,
            connection,
            settings: state.settings,
            archivedCount: state.archivedCount,
          },
        ]
      : state.machines.filter((row) => state.filter === null || state.filter === row.id);
  const live = new Map<string, Target>();
  for (const machine of machines) {
    const connection = connectionId(machine.connection);
    if (machine.active && connection !== undefined) {
      const usage = usageOf(source.forMachine?.(machine.id) ?? source);
      live.set(machine.id, { usage, name: machine.name, connection });
    }
  }
  const chosen = machines[0];
  return (
    <SettingsPageBody>
      {machines.length > 1 ? (
        <Button
          onClick={() => {
            closeSettings();
            showView({ kind: "usage" });
          }}
        >
          View plan limits
        </Button>
      ) : (
        <SettingsGroup title="Plan limits">
          <div className="flex items-center justify-between px-3 py-2">
            <span>{state.filter === null ? "All machines" : chosen?.name}</span>
            <Button
              disabled={!live.size}
              onClick={() => {
                setRefresh((value) => value + 1);
                for (const { usage } of live.values()) void usage.read(true);
              }}
            >
              Refresh usage
            </Button>
          </div>

          {machines.map((machine) => {
            const target = live.get(machine.id);
            return (
              <section
                key={machine.id}
                aria-label={machine.name}
                className="px-3 py-2 wrap-anywhere"
              >
                <h4 className={target ? "font-medium" : "text-muted"}>{machine.name}</h4>
                {target ? (
                  <PlanLimits target={target} now={now} />
                ) : (
                  <span className="sr-only">{directorySummary(machine).text}</span>
                )}
              </section>
            );
          })}
        </SettingsGroup>
      )}
      <Stopped sessions={state.sessions} live={live} now={now} />
      {state.filter !== null && (
        <SettingsGroup title="When a limit stops a turn">
          {chosen && (
            <LimitSettings
              usage={usageOf(source.forMachine?.(chosen.id) ?? source)}
              settings={chosen.settings}
              online={live.has(chosen.id)}
            />
          )}
        </SettingsGroup>
      )}
      <Reports machines={machines} live={live} state={state} refresh={refresh} />
    </SettingsPageBody>
  );
}
