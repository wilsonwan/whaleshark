import { useMemo, useState, useSyncExternalStore } from "react";
import { useDesktop } from "../connection";
import { notificationSupport, sendTestNotification, useAlertsOn } from "../notifications";
import { Button } from "../ui/Button";
import { Switch } from "../ui/Switch";

export function NotificationStep() {
  const { notifications } = useDesktop();
  const support = useMemo(() => notificationSupport(notifications), [notifications]);
  const { supported } = useSyncExternalStore(support.subscribe, support.get);
  const [on, turn] = useAlertsOn();
  const [sent, setSent] = useState(false);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-card bg-fill px-3.5 py-3">
        <Switch
          label="Notifications"
          checked={supported && on}
          disabled={!supported}
          onCheckedChange={turn}
        />
        <Button
          size="small"
          disabled={!supported}
          onClick={() => {
            sendTestNotification(notifications);
            setSent(true);
          }}
        >
          Send a test
        </Button>
      </div>
      <p role="status" className="text-small text-muted">
        {!supported
          ? "Desktop notifications are unavailable."
          : sent
            ? "If no notification appears, check that your system allows notifications for Whaleshark."
            : null}
      </p>
    </div>
  );
}
