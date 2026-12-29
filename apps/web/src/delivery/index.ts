import { savedSettingsFeature } from "@whaleshark/protocol";
import { readSavedSetting, useSavedSetting } from "../saved-settings";
import { hasFeature, type ConnectionStatus } from "../sessions";

/** How a message goes to an agent that works, as the person set it. */
export function followUpDelivery(
  connection: ConnectionStatus,
  steer: boolean,
  waitForEnd = readSavedSetting("sessions.waitForEnd"),
): "steer" | "queue" {
  const wait =
    waitForEnd &&
    (hasFeature(connection, savedSettingsFeature) ||
      (connection.source === "server" && connection.lastFeatures?.includes(savedSettingsFeature)));
  return steer && !wait ? "steer" : "queue";
}

export function useFollowUpDelivery(connection: ConnectionStatus, steer: boolean) {
  const [waitForEnd] = useSavedSetting("sessions.waitForEnd");
  return followUpDelivery(connection, steer, waitForEnd);
}
