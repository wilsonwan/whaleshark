import { suggestNameFeature } from "@whaleshark/protocol";
import type { SessionSource } from "./data";
import type { Session } from "./model";
import { hasFeature, ready } from "./ready";
import { useTitleApiState } from "./title-api-state";

/** Whether an agent or a service can write a name for the session. */
export function useNameWriter(source: SessionSource, session: Session) {
  const connection = source.getConnection();
  const settings = source.getState()?.settings ?? null;
  const writer = settings?.titleWriter;
  const available =
    !!session.title && ready(connection) && hasFeature(connection, suggestNameFeature);
  const { status } = useTitleApiState(
    available && writer === "api" && settings?.titleApi
      ? { source, settings, connection }
      : undefined,
  );
  if (!available || writer === undefined) return false;
  if (writer === "api") return status?.ok && status.value.canWriteTitles;
  return source.canWriteTitles?.(writer?.agent ?? session.agent);
}
