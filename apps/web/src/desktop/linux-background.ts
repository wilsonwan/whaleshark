import { useEffect, useState } from "react";
import { callable } from "./callable";

/** Staying open while the window is closed. */
export interface BackgroundState {
  on: boolean;
  trayAvailable?: boolean;
  /** The person turned the start at sign-in off in Windows. */
  notAtSignIn?: true;
}

export type BackgroundReply = { ok: true } | { ok: false; message: string };

export interface DesktopBackground {
  state(): Promise<BackgroundState>;
  onChange(listener: (state: BackgroundState) => void): () => void;
  set(on: boolean): Promise<BackgroundReply>;
  /** The window was closed and the app goes on. */
  onClosed(listener: () => void): () => void;
}

const off: BackgroundState = { on: false };

const record = (value: unknown) =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};

function readState(value: unknown): BackgroundState {
  const { on, notAtSignIn, trayAvailable } = record(value);
  return {
    on: on === true,
    ...(typeof trayAvailable === "boolean" && { trayAvailable }),
    ...(notAtSignIn === true && { notAtSignIn }),
  };
}

export function readBackground(value: unknown): DesktopBackground | undefined {
  const { state, onChange, set, onClosed } = record(value);
  if (!callable(state) || !callable(onChange) || !callable(set) || !callable(onClosed)) return;
  const listen = (stop: unknown) => () => {
    if (callable(stop)) stop();
  };
  const answer = (ask: () => unknown) =>
    Promise.resolve()
      .then(ask)
      .catch(() => null);
  return {
    state: async () => readState(await answer(() => state())),
    onChange: (listener) => listen(onChange((next: unknown) => listener(readState(next)))),
    set: async (on) => {
      const { ok, message } = record(await answer(() => set(on)));
      if (ok === true) return { ok };
      return {
        ok: false,
        message:
          typeof message === "string" && message
            ? message
            : "Whaleshark could not read the answer.",
      };
    },
    onClosed: (listener) => listen(onClosed(() => listener())),
  };
}

export function useBackground(background: DesktopBackground | undefined): BackgroundState {
  const [state, setState] = useState(off);
  useEffect(() => {
    if (!background) return;
    let told = false;
    let active = true;
    const stop = background.onChange((next) => {
      told = true;
      setState(next);
    });
    void background.state().then((first) => {
      if (active && !told) setState(first);
    });
    return () => {
      active = false;
      stop();
    };
  }, [background]);
  return state;
}

/** Turns it on or off, and tells what did not work. */
export function useSetBackground(background: DesktopBackground | undefined) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const set = async (on: boolean) => {
    if (!background) return;
    setBusy(true);
    setFailure(undefined);
    const reply = await background.set(on);
    setBusy(false);
    if (!reply.ok) setFailure(reply.message);
  };
  return { busy, failure, set };
}
