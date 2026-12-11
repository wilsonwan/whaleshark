import type { DictationDevice, DictationState } from "@whaleshark/protocol";
import {
  createContext,
  createElement,
  useContext,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type { Outcome } from "../sessions/project-actions";

export interface MachineDictation extends DictationState {
  /** True while a dictation runs on the machine. False when the server does not say. */
  dictating: boolean;
}

export type UnavailableReason =
  | "not-connected"
  | "no-dictation"
  | "subscribing"
  /** The server did not give a state the app can read. The source asks again by itself. */
  | "unreadable";

export type DictationStatus =
  | { status: "available"; state: MachineDictation }
  | { status: "unavailable"; reason: UnavailableReason };

export interface DictationChange {
  model?: string;
  device?: DictationDevice;
}

/** No action changes the state itself: what it does reaches the UI as a new state. */
export interface DictationSource {
  readonly sample: boolean;
  /** The same object until the next change. */
  state: () => DictationStatus;
  subscribe: (listener: () => void) => () => void;
  configure: (change: DictationChange) => Promise<Outcome<void>>;
  download: (model: string) => Promise<Outcome<void>>;
  cancelDownload: (model: string) => Promise<Outcome<void>>;
  deleteModel: (model: string) => Promise<Outcome<void>>;
  resetGpu: () => Promise<Outcome<void>>;
}

const DictationContext = createContext<DictationSource | null>(null);

export function DictationProvider({
  source,
  children,
}: {
  source: DictationSource;
  children: ReactNode;
}) {
  return createElement(DictationContext.Provider, { value: source }, children);
}

export function useDictationSource(): DictationSource {
  const source = useContext(DictationContext);
  if (!source) throw new Error("No dictation source");
  return source;
}

export function useDictation(): DictationStatus {
  const source = useDictationSource();
  return useSyncExternalStore(source.subscribe, source.state, source.state);
}
