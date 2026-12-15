import { useDesktop } from "../connection/ServerSetup";
import { UpdateSettings } from "../update/Updates";
import { appVersionLabel } from "./app-version";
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
    </SettingsPageBody>
  );
}
