import { compareVersions, parseVersion } from "@whaleshark/protocol";
import { useLayoutEffect, useState } from "react";
import { useDesktop } from "../connection/ServerSetup";
import { SettingsGroup, SettingsRow } from "../settings/SettingsGroup";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Switch } from "../ui/Switch";
import { canCheck, check, downloadAction, observe, useUpdate } from "./current";
import { failures, type UpdateState } from "./desktop";

const releases = "https://github.com/wilsonwan/whaleshark/releases";

function open(path = "") {
  window.open(releases + path, "_blank", "noopener,noreferrer");
}

function mib(bytes: number) {
  return (bytes / 1048576).toFixed(1);
}

function status(state: UpdateState) {
  switch (state.kind) {
    case "idle":
      return state.checked === undefined
        ? ""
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
        {offered && <Button onClick={() => open("/tag/v" + state.version)}>What's new</Button>}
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
  const [later, setLater] = useState<{ version: string; failure?: number }>();
  if (
    !state?.version ||
    (later &&
      ((state.kind === "available" &&
        compareVersions(parseVersion(state.version)!, parseVersion(later.version)!) <= 0) ||
        (state.kind === "failed" && later.failure === state.offerId)))
  )
    return null;
  return (
    <section
      aria-label="Update"
      className="mx-2 mb-2 flex max-h-40 flex-col gap-2 overflow-auto rounded-lg border border-line bg-surface-2 p-3 text-small"
    >
      <Details
        state={state}
        later={() =>
          setLater({
            version: state.version!,
            failure: state.kind === "failed" ? state.offerId : undefined,
          })
        }
      />
    </section>
  );
}

export function UpdateSettings() {
  const { update } = useDesktop();
  const state = useUpdate();
  return (
    <SettingsGroup title="Updates">
      {!update ? (
        <div className="flex flex-wrap items-center gap-2 px-3.5 py-2.5 text-small">
          <p>
            This copy of Whaleshark is not updated by itself. Get new versions from the project's
            releases.
          </p>
          <Button onClick={() => open()}>Open releases</Button>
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
            <div className="flex flex-col gap-2 px-3.5 py-2.5 text-small">
              <div className="flex items-center gap-2">
                <Button disabled={!canCheck(state)} onClick={check}>
                  Check now
                </Button>
                {state.version && <Badge variant="accent">{state.version}</Badge>}
              </div>
              {state.problem && (
                <p role="status">
                  {state.problem === "storage"
                    ? "Could not read or save update settings. Automatic checks are paused."
                    : "The last update was interrupted."}
                </p>
              )}
              <Details state={state} />
            </div>
          </>
        )
      )}
    </SettingsGroup>
  );
}
