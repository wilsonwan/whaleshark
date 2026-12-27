import { savedSettingsFeature } from "@whaleshark/protocol";
import { useSavedSetting } from "../saved-settings";
import { hasFeature, type ConnectionStatus } from "../sessions";

export function useFollowUpDelivery(
  connection: ConnectionStatus,
  steer: boolean,
): "steer" | "queue" {
  const [waitForEnd] = useSavedSetting("sessions.waitForEnd");
  const wait =
    waitForEnd &&
    (hasFeature(connection, savedSettingsFeature) ||
      (connection.source === "server" && connection.lastFeatures?.includes(savedSettingsFeature)));
  return steer && !wait ? "steer" : "queue";
}
