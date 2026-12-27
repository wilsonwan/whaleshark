import type { DeviceUse } from "@whaleshark/protocol";
import { splitId, useSourceState, type Session } from "../sessions";

export const bareId = (id: string) => splitId(id)?.id ?? id;

export interface DeviceUser {
  /** Whether it is the agent of the session that is shown. */
  isOwn: boolean;
  /** The title of its session, once the app knows it. */
  title: string | undefined;
}

/** Whose agent uses a device that is shown in `session`. */
export function useDeviceUser(session: Session): (use: DeviceUse) => DeviceUser {
  const sessions = useSourceState()?.sessions;
  return ({ session: user }) => ({
    isOwn: bareId(session.id) === user,
    title: sessions?.find(({ machine, id }) => machine === session.machine && bareId(id) === user)
      ?.title,
  });
}
