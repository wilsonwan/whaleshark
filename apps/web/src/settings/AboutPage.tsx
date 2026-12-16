import { useState } from "react";
import { useDesktop } from "../connection/ServerSetup";
import { useMachineName } from "../machines/name";
import { useConnection } from "../sessions/data";
import { Button } from "../ui/Button";
import { UpdateSettings } from "../update/Updates";
import { appVersionLabel } from "./app-version";
import { bugDetails } from "./bug-details";
import { useScope } from "./scope";
import { SettingsGroup, SettingsPageBody, SettingsRow } from "./SettingsGroup";

export function AboutPage() {
  const { app, sandboxOff } = useDesktop();
  return (
    <SettingsPageBody>
      {app && (
        <SettingsGroup title="Whaleshark">
          <SettingsRow
            name="App version"
            control={() => <span>{appVersionLabel(app.version)}</span>}
          />
          {sandboxOff && (
            <p className="px-3.5 py-1.5 text-small text-muted">
              Chromium’s sandbox is off because this system blocks user namespaces.
            </p>
          )}
        </SettingsGroup>
      )}
      <UpdateSettings />
      <HelpGroup />
    </SettingsPageBody>
  );
}

function HelpGroup() {
  const { app, logs } = useDesktop();
  const { machines } = useScope();
  const connection = useConnection();
  const name = useMachineName();
  const [logsFailure, setLogsFailure] = useState<string | null>(null);
  const [copied, setCopied] = useState<"copied" | "failed" | null>(null);
  const connections =
    machines.length > 0
      ? machines.map((machine) => ({ name: machine.name, connection: machine.connection }))
      : [{ name: name ?? "This connection", connection }];
  async function copy() {
    const text = bugDetails(app, navigator.userAgent, connections);
    try {
      await navigator.clipboard.writeText(text);
      setCopied("copied");
    } catch {
      setCopied("failed");
    }
  }
  return (
    <SettingsGroup title="Help">
      {logs && (
        <SettingsRow
          name="Open logs folder"
          description="The logs of the server on this computer."
          failure={logsFailure}
          control={() => (
            <Button
              onClick={() => {
                setLogsFailure(null);
                void logs.open().then((failure) => setLogsFailure(failure || null));
              }}
            >
              Open
            </Button>
          )}
        />
      )}
      <SettingsRow
        name="Copy details for a bug report"
        description="The app's version, the system and each connection's server version."
        failure={copied === "failed" ? "The details could not be copied." : null}
        control={() => (
          <span className="flex items-center gap-2">
            {copied === "copied" && (
              <span role="status" className="text-small text-muted">
                Copied
              </span>
            )}
            <Button onClick={() => void copy()}>Copy</Button>
          </span>
        )}
      />
    </SettingsGroup>
  );
}
