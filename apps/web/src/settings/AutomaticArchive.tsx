import { useEffect, useState } from "react";
import type { Params } from "@whaleshark/protocol";
import type { MachineSettings, Outcome, SessionSource, SettingsChange } from "../sessions";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { Switch } from "../ui/Switch";
import { SettingsRow } from "./SettingsGroup";

type Proposal = Params<"sessions.previewArchive">;

function Preview({
  source,
  proposal,
  busy,
  apply,
  cancel,
}: {
  source: SessionSource;
  proposal: Proposal;
  busy: boolean;
  apply: () => void;
  cancel: () => void;
}) {
  const [result, setResult] = useState<Outcome<number>>();
  const [attempt, setAttempt] = useState(0);
  const { archiveIdleDays, archiveKeepPullRequests } = proposal;
  useEffect(() => {
    let current = true;
    void source
      .previewArchive({ archiveInactive: true, archiveIdleDays, archiveKeepPullRequests })
      .then((reply) => {
        if (current) setResult(reply);
      });
    return () => {
      current = false;
    };
  }, [source, archiveIdleDays, archiveKeepPullRequests, attempt]);
  return (
    <div className="flex flex-wrap items-center gap-2 px-3.5 py-2 text-ui">
      <span role="status" className="mr-auto">
        {!result
          ? "Checking sessions on this computer…"
          : result.ok
            ? `${result.value} ${result.value === 1 ? "session" : "sessions"} would move to Archived now.`
            : `Could not count sessions. ${result.failure.message}`}
      </span>
      {result && !result.ok && (
        <Button
          onClick={() => {
            setResult(undefined);
            setAttempt(attempt + 1);
          }}
        >
          Retry
        </Button>
      )}
      <Button disabled={busy} onClick={cancel}>
        Cancel
      </Button>
      <Button variant="primary" disabled={busy || !result?.ok} onClick={apply}>
        Apply
      </Button>
    </div>
  );
}

export function AutomaticArchive({
  source,
  settings,
}: {
  source: SessionSource;
  settings: MachineSettings;
}) {
  const {
    archiveInactive = false,
    archiveIdleDays = 7,
    archiveKeepPullRequests = false,
    archiveOnClose = false,
  } = settings;
  const [active, setActive] = useState(archiveInactive);
  const [days, setDays] = useState(String(archiveIdleDays));
  const [keep, setKeep] = useState(archiveKeepPullRequests);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const valid = /^\d+$/.test(days) && Number(days) >= 1 && Number(days) <= 365;
  const proposal = {
    archiveInactive: active,
    archiveIdleDays: Number(days),
    archiveKeepPullRequests: keep,
  };
  const changed =
    !archiveInactive ||
    !valid ||
    Number(days) !== archiveIdleDays ||
    keep !== archiveKeepPullRequests;
  function cancel() {
    setActive(archiveInactive);
    setDays(String(archiveIdleDays));
    setKeep(archiveKeepPullRequests);
    setError(undefined);
  }
  async function save(change: SettingsChange) {
    setBusy(true);
    setError(undefined);
    const reply = await source.updateSettings(change);
    if (!reply.ok) setError(reply.failure.message);
    setBusy(false);
  }
  return (
    <>
      <SettingsRow
        name="Archive inactive sessions"
        description="Move idle sessions and their subagents to Archived when work has stopped."
        control={(id) => (
          <Switch
            aria-labelledby={id}
            checked={active}
            disabled={busy}
            onCheckedChange={(next) => {
              if (next) setActive(true);
              else if (archiveInactive) void save({ archiveInactive: false });
              else cancel();
            }}
          />
        )}
      />
      {active && (
        <>
          <SettingsRow
            name="Days without activity"
            description="Count full 24-hour days since the last activity in the conversation or its subagents."
            failure={valid ? null : "Enter a whole number from 1 to 365."}
            control={(id) => (
              <Input
                className="w-20"
                aria-labelledby={id}
                inputMode="numeric"
                value={days}
                aria-invalid={!valid}
                disabled={busy}
                onChange={(event) => setDays(event.target.value)}
              />
            )}
          />
          <SettingsRow
            name="Keep sessions with pull requests"
            description="Skip linked pull requests when checking for inactivity. Merge and close rules still apply."
            control={(id) => (
              <Switch
                aria-labelledby={id}
                checked={keep}
                disabled={busy}
                onCheckedChange={setKeep}
              />
            )}
          />
          {changed &&
            (valid ? (
              <Preview
                key={JSON.stringify(proposal)}
                source={source}
                proposal={proposal}
                busy={busy}
                apply={() => void save(proposal)}
                cancel={cancel}
              />
            ) : (
              <div className="flex justify-end gap-2 px-3.5 py-2">
                <Button onClick={cancel}>Cancel</Button>
                <Button variant="primary" disabled>
                  Apply
                </Button>
              </div>
            ))}
        </>
      )}
      <SettingsRow
        name="Archive when a pull request closes without merging"
        description="Wait for all linked pull requests to close or merge and for work to stop."
        control={(id) => (
          <Switch
            aria-labelledby={id}
            checked={archiveOnClose}
            disabled={busy}
            onCheckedChange={(value) => void save({ archiveOnClose: value })}
          />
        )}
      />
      {error && (
        <div role="alert" className="px-3.5 text-ui text-error">
          {error}
        </div>
      )}
    </>
  );
}
