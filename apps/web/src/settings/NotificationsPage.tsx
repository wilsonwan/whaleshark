import { useMemo, useSyncExternalStore } from "react";
import { useDesktop } from "../connection";
import { notificationSupport, sendTestNotification, useAlertsOn } from "../notifications";
import { useSavedSetting } from "../saved-settings/store";
import { Button } from "../ui/Button";
import { Select } from "../ui/SearchSelect";
import { Switch } from "../ui/Switch";
import { SettingsGroup, SettingsMore, SettingsPageBody, SettingsRow } from "./SettingsGroup";

const rows = [
  {
    kind: "approval",
    name: "An agent asks for approval",
    description: "Also for trust and secrets",
  },
  { kind: "question", name: "An agent has a question" },
  {
    kind: "finished",
    name: "An agent finishes",
    description: "Also when the coordinator of a project writes",
  },
  { kind: "failed", name: "An agent fails" },
  { kind: "automation", name: "An automation fails" },
] as const;

const choices = [
  { value: "sound", label: "With sound" },
  { value: "quiet", label: "Without sound" },
  { value: "quiet-away", label: "When I'm in another window" },
  { value: "off", label: "Off" },
] as const;

export function NotificationsPage() {
  const { notifications } = useDesktop();
  const support = useMemo(() => notificationSupport(notifications), [notifications]);
  const { supported, badgeSupported } = useSyncExternalStore(support.subscribe, support.get);
  const [on, turn] = useAlertsOn();
  const [asked, setAsked] = useSavedSetting("notify.asked");
  const [badge, setBadge] = useSavedSetting("notify.badge");
  const disabled = !supported || !on;
  return (
    <SettingsPageBody>
      <SettingsGroup label="Notifications">
        <SettingsRow
          name="Notifications on this computer"
          description={supported ? "Your phone has its own setting" : "Not available here"}
          control={(id) => (
            <Switch
              aria-labelledby={id}
              disabled={!supported}
              checked={supported && on}
              onCheckedChange={turn}
            />
          )}
        />
      </SettingsGroup>
      <SettingsGroup title="Tell me when">
        {rows.map((row) => (
          <AlertRow key={row.kind} {...row} disabled={disabled} />
        ))}
      </SettingsGroup>
      <SettingsGroup title="Try it">
        <SettingsRow
          name="Send a test"
          description="If nothing appears, check that your system allows notifications for Whaleshark"
          control={(id) => (
            <Button
              aria-describedby={id}
              disabled={!supported}
              onClick={() => sendTestNotification(notifications)}
            >
              Send
            </Button>
          )}
        />
      </SettingsGroup>
      <SettingsMore>
        <SettingsRow
          name="Show what is asked"
          description="The question, the command or how the answer starts"
          control={(id) => (
            <Switch
              aria-labelledby={id}
              disabled={disabled}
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
      </SettingsMore>
    </SettingsPageBody>
  );
}

function AlertRow({
  kind,
  name,
  description,
  disabled,
}: {
  kind: (typeof rows)[number]["kind"];
  name: string;
  description?: string;
  disabled: boolean;
}) {
  const [alert, setAlert] = useSavedSetting(`notify.${kind}`);
  return (
    <SettingsRow
      name={name}
      description={description}
      control={(id) => (
        <Select
          aria-labelledby={id}
          className="w-auto max-w-64"
          disabled={disabled}
          items={choices}
          value={alert}
          onValueChange={setAlert}
        />
      )}
    />
  );
}
