import { useMemo, useSyncExternalStore } from "react";
import { useDesktop } from "../connection";
import { notificationSupport } from "../notifications";
import { useSavedSetting } from "../saved-settings/store";
import { Button } from "../ui/Button";
import { Select } from "../ui/SearchSelect";
import { Switch } from "../ui/Switch";
import { SettingsGroup, SettingsPageBody, SettingsRow } from "./SettingsGroup";

const rows = [
  [
    "approval",
    "Approval",
    "An agent asks to run something, edit a file, trust a project or be given a secret.",
  ],
  ["question", "Question", "An agent asks a question and waits for the answer."],
  ["finished", "Finished", "A turn ended."],
  ["failed", "Failed", "A turn ended with an error."],
] as const;

const choices = [
  { value: "sound", label: "Alert with sound" },
  { value: "quiet", label: "Alert" },
  { value: "quiet-away", label: "Alert when the window is not focused" },
  { value: "off", label: "Off" },
] as const;

export function NotificationsPage() {
  const { notifications } = useDesktop();
  const support = useMemo(() => notificationSupport(notifications), [notifications]);
  const { supported, badgeSupported } = useSyncExternalStore(support.subscribe, support.get);
  const [automation, setAutomation] = useSavedSetting("notify.automation");
  const [asked, setAsked] = useSavedSetting("notify.asked");
  const [badge, setBadge] = useSavedSetting("notify.badge");
  return (
    <SettingsPageBody>
      <SettingsGroup title="Desktop notifications">
        {!supported && (
          <p className="px-3.5 py-1.5 text-small text-muted">
            Desktop notifications are unavailable.
          </p>
        )}
        {rows.map(([kind, name, description]) => (
          <AlertRow
            key={kind}
            kind={kind}
            name={name}
            description={description}
            disabled={!supported}
          />
        ))}
        <SettingsRow
          name="Automation failed"
          description={
            <span className="whitespace-normal">
              A run of an automation failed. Choosing the notification opens its run history.
            </span>
          }
          control={(id) => (
            <Switch
              aria-labelledby={id}
              disabled={!supported}
              checked={automation !== "off"}
              onCheckedChange={(on) => setAutomation(on ? "sound" : "off")}
            />
          )}
        />
        <SettingsRow
          name="Show what is asked"
          description={
            <span className="whitespace-normal">
              A notification shows the question, the command or how the answer starts. When this is
              off, it only says that there is one.
            </span>
          }
          control={(id) => (
            <Switch
              aria-labelledby={id}
              disabled={!supported}
              checked={asked}
              onCheckedChange={setAsked}
            />
          )}
        />
        {badgeSupported && (
          <SettingsRow
            name="Count sessions that need you on the app's icon"
            control={(id) => (
              <Switch aria-labelledby={id} checked={badge} onCheckedChange={setBadge} />
            )}
          />
        )}
      </SettingsGroup>
      <SettingsGroup title="Test">
        <SettingsRow
          name="Test notification"
          description={
            <span className="whitespace-normal">
              If no notification appears, check that your system allows notifications for
              Whaleshark.
            </span>
          }
          control={() => (
            <Button
              disabled={!supported}
              onClick={() =>
                void notifications?.show({
                  key: "test",
                  title: "Whaleshark",
                  body: "Notifications are working",
                  silent: false,
                  urgency: "normal",
                })
              }
            >
              Send a test notification
            </Button>
          )}
        />
        <p className="px-3.5 py-1.5 text-small text-muted">
          Whether a sound plays depends on your system's notification settings. Do not disturb is
          your system's: Whaleshark's notifications follow it. The Android app has its own
          notification settings, in the system's settings for the app.
        </p>
      </SettingsGroup>
    </SettingsPageBody>
  );
}

function AlertRow({
  kind,
  name,
  description,
  disabled,
}: {
  kind: (typeof rows)[number][0];
  name: string;
  description: string;
  disabled: boolean;
}) {
  const [alert, setAlert] = useSavedSetting(`notify.${kind}`);
  return (
    <SettingsRow
      name={name}
      description={<span className="whitespace-normal">{description}</span>}
      control={(id) => (
        <Select
          aria-labelledby={id}
          className="w-72"
          disabled={disabled}
          items={choices}
          value={alert}
          onValueChange={setAlert}
        />
      )}
    />
  );
}
