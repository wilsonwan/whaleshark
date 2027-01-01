import type { DictationState, KnownEvent, Params, Result } from "@whaleshark/protocol";
import {
  createContext,
  createElement,
  useContext,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { CloudActionsContext, useCloudRequests } from "./cloud-actions";
import type { Microphone } from "./microphone";
import type { Outcome } from "../sessions";

export type MachineDictation = DictationState;

export type UnavailableReason =
  | "not-connected"
  | "no-dictation"
  | "subscribing"
  /** The server did not give a state the app can read. The source asks again by itself. */
  | "unreadable";

export type DictationStatus =
  | {
      status: "available";
      state: MachineDictation;
      /** Whether `dictation.begin` takes an engine and terms, as from a newer server. */
      engines?: boolean;
      options?: boolean;
    }
  | { status: "unavailable"; reason: UnavailableReason };

export type DictationEvent = Extract<
  KnownEvent,
  {
    name:
      | "dictation.notice"
      | "dictation.preview"
      | "dictation.text"
      | "dictation.cleaning"
      | "dictation.revised"
      | "dictation.ended";
  }
>;
export type DictationListener = (event: DictationEvent) => void;

export type DictationChange = Params<"dictation.configure">;
export type CloudSettings = NonNullable<MachineDictation["cloud"]>;

export interface WordList {
  subscribe: (listener: () => void) => () => void;
  snapshot: () => Outcome<Result<"dictation.wordList">> | null;
  refresh: () => void;
}

type WordListWrite<
  M extends
    | "dictation.addTerm"
    | "dictation.updateTerm"
    | "dictation.removeTerm"
    | "dictation.addHeardAs",
> = (params: Params<M>) => Promise<Outcome<Result<M>>>;

/** No action changes the state itself: what it does reaches the UI as a new state. */
export interface DictationSource {
  readonly sample: boolean;
  close?: () => void;
  readonly microphone: Microphone;
  microphoneDenied?: () => Promise<boolean>;
  /** The same object until the next change. */
  state: () => DictationStatus;
  subscribe: (listener: () => void) => () => void;
  wordList: (project: string | null) => WordList;
  addTerm: WordListWrite<"dictation.addTerm">;
  updateTerm: WordListWrite<"dictation.updateTerm">;
  removeTerm: WordListWrite<"dictation.removeTerm">;
  addHeardAs: WordListWrite<"dictation.addHeardAs">;
  begin: (
    listener: DictationListener,
    params: Params<"dictation.begin">,
  ) => Promise<Outcome<Result<"dictation.begin">>>;
  audio: (chunk: Params<"dictation.audio">) => Promise<Outcome<void>>;
  skipCleanUp?: (dictation: string) => Promise<Outcome<void>>;
  finish: (dictation: string) => Promise<Outcome<void>>;
  cancel: (dictation: string) => Promise<Outcome<void>>;
  configure: (change: DictationChange) => Promise<Outcome<void>>;
  setKey: (params: Params<"dictation.setKey">) => Promise<Outcome<void>>;
  removeKey: (params: Params<"dictation.removeKey">) => Promise<Outcome<void>>;
  consent: (params: Params<"dictation.consent">) => Promise<Outcome<void>>;
  download: (model: string) => Promise<Outcome<void>>;
  cancelDownload: (model: string) => Promise<Outcome<void>>;
  deleteModel: (model: string) => Promise<Outcome<void>>;
  unload: () => Promise<Outcome<void>>;
  resetGpu: () => Promise<Outcome<void>>;
  /**
   * The local model to offer a person who speaks `languages`, the most used first, or null when
   * none suits the computer. An older server offers the one it uses.
   */
  recommend: (languages: readonly string[]) => Promise<Outcome<string | null>>;
}

const DictationContext = createContext<DictationSource | null>(null);

export function DictationProvider({
  source,
  children,
}: {
  source: DictationSource;
  children: ReactNode;
}) {
  const actions = useCloudRequests(source);
  return createElement(
    DictationContext.Provider,
    { value: source },
    createElement(CloudActionsContext.Provider, { value: actions }, children),
  );
}

export function useDictationSource(): DictationSource {
  const source = useContext(DictationContext);
  if (!source) throw new Error("No dictation source");
  return source;
}

export function useDictation(): DictationStatus {
  return useDictationOf(useDictationSource());
}

export function useDictationOf(source: DictationSource): DictationStatus {
  return useSyncExternalStore(source.subscribe, source.state, source.state);
}
