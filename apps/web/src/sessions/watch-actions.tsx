import { createContext, useRef, useState, type ReactNode } from "react";
import type { ConnectionStatus, SessionSource } from "./data";
import type { Session } from "./model";

interface Pending {
  source: SessionSource;
  connection: ConnectionStatus;
  session: Session;
  on: boolean;
  link: string;
}
export const WatchActions = createContext<{
  pending: readonly Pending[];
  begin: (action: Pending) => (() => void) | undefined;
} | null>(null);

export function WatchProvider({ children }: { children?: ReactNode }) {
  const active = useRef<Pending[]>([]);
  const [pending, show] = useState<Pending[]>([]);
  function begin(action: Pending) {
    if (
      active.current.some(
        (p) =>
          p.source === action.source &&
          p.connection === action.connection &&
          p.session.id === action.session.id,
      )
    )
      return;
    active.current = [...active.current, action];
    show(active.current);
    return () => {
      active.current = active.current.filter((p) => p !== action);
      show(active.current);
    };
  }
  return <WatchActions.Provider value={{ pending, begin }}>{children}</WatchActions.Provider>;
}
