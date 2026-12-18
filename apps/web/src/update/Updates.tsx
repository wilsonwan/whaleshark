import { useLayoutEffect } from "react";
import { useDesktop } from "../connection/ServerSetup";
import { openHelp } from "../help/dialogs";
import { openPage, releasePage, releases } from "../help/links";
import { settingNameMark } from "../settings/reveal";
import { SettingsGroup, SettingsRow } from "../settings/SettingsGroup";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Switch } from "../ui/Switch";
import { canCheck, check, downloadAction, observe, useUpdate } from "./current";
import { failures, type UpdateState } from "./desktop";

function mib(bytes: number) {
  return (bytes / 1048576).toFixed(1);
}

function status(state: UpdateState) {
  switch (state.kind) {
    case "idle":
      return state.checked === undefined
        ? "Not checked since Whaleshark opened."
        : "Up to date (checked " + new Date(state.checked).toLocaleString() + ")";
    case "checking":
      return "Checking for updates…";
    case "available":
      return "Version " + state.version + " is available.";
    case "waiting":
      return "Waiting for dictation or upload to finish…";
    case "downloading":
      return (
        "Downloading " +
        state.version +
        "… " +
        mib(state.received!) +
        (state.total ? " of " + mib(state.total) : "") +
        " MiB"
      );
    case "verifying":
      return "Verifying the download…";
    case "ready":
      return "Whaleshark will restart to finish updating.";
    case "failed":
      return failures[state.reason!];
  }
}

function Details({ state, later }: { state: UpdateState; later?: () => void }) {
  const { update } = useDesktop();
  const download = downloadAction(state);
  const offered = state.result === "available" && canCheck(state);
  return (
    <>
      <p className="font-medium text-primary" role="status">
        {status(state)}
      </p>
      <div className="flex flex-wrap gap-1.5">
        {download && (
          <Button variant="primary" onClick={download}>
            {state.kind === "failed" ? "Retry" : "Download and restart"}
          </Button>
        )}
        {offered && (
          <Button onClick={() => openPage(releasePage(state.version!))}>What's new</Button>
        )}
        {offered && later && <Button onClick={later}>Later</Button>}
        {["waiting", "downloading", "verifying"].includes(state.kind) && (
          <Button onClick={() => update?.cancel()}>Cancel</Button>
        )}
      </div>
    </>
  );
}

export function UpdateNotice() {
  const { update } = useDesktop();
  useLayoutEffect(() => observe(update), [update]);
  const state = useUpdate();
  if (!state?.version || state.dismissed) return null;
  return (
    <section
      aria-label="Update"
      className="mx-2 mb-2 flex max-h-40 flex-col gap-2 overflow-auto rounded-lg border border-line bg-surface-2 p-3 text-small"
    >
      <Details state={state} later={() => update?.later(state.version!, state.offerId!)} />
    </section>
  );
}

export function UpdateSettings() {
  const { update } = useDesktop();
  const state = useUpdate();
  return (
    <SettingsGroup title="Updates">
      {!update ? (
        <div className="flex items-center gap-4 px-3.5 py-1.5 text-small">
          <p className="min-w-0 flex-1">
            This copy of Whaleshark is not updated by itself. Get new versions from the project's
            releases.
          </p>
          <Button className="shrink-0" onClick={() => openPage(releases)}>
            Open releases
          </Button>
        </div>
      ) : (
        state && (
          <>
            <SettingsRow
              name="Check for updates"
              description={
                <span className="block whitespace-normal">
                  Asks the project's releases on GitHub once a day. GitHub sees this computer's
                  address and the app's version.
                </span>
              }
              control={(id) => (
                <Switch
                  aria-labelledby={id}
                  checked={state.automatic}
                  onCheckedChange={(on) => update.setAutomatic(on)}
                />
              )}
            />
            <div
              {...{ [settingNameMark]: "Check now" }}
              className="flex items-start gap-4 rounded-md px-3.5 py-1.5 text-small transition-colors duration-500 data-found:bg-accent-soft"
            >
              <div className="flex min-w-0 flex-1 flex-col gap-2 py-1.25">
                {state.problem && (
                  <p role="status">
                    {state.problem === "storage"
                      ? "Could not read or save update settings. Automatic checks are paused."
                      : "The last update was interrupted."}
                  </p>
                )}
                <Details state={state} />
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {state.version && <Badge variant="accent">{state.version}</Badge>}
                <Button disabled={!canCheck(state)} onClick={check}>
                  Check now
                </Button>
              </div>
            </div>
          </>
        )
      )}
      <SettingsRow
        name="What's new"
        description="The release notes of this version, from GitHub."
        control={(id) => (
          <Button aria-describedby={id} onClick={() => openHelp("notes")}>
            Open
          </Button>
        )}
      />
    </SettingsGroup>
  );
}
