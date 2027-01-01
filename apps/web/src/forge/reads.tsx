import { checkedSource, type Verify } from "./identity";
import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { Failure, Outcome } from "../sessions";
import { Problem, problemText } from "./Problem";
import type { ForgeSource, RoutedForge } from "./source";
import type { ForgeView, Row } from "./navigation";

export interface ReadItem {
  /** The `repositoryKey` of its repository. */
  repository: string;
  row: Row;
}

export const ForgeListContext = createContext<{
  picker: ReactNode;
  read?: ReadItem;
  refresh: () => void;
  takeRefresh?: (item: ForgeView) => boolean;
} | null>(null);

export interface Access {
  reads?: Set<() => void>;
  work?: ReturnType<typeof import("./work").projectWork>;
  verify?: Verify;
  view: ForgeView;
  /** Told what an item reads, so that its row in the list says the same. */
  onRead?: (read: ReadItem) => void;
  redirect: (next: ForgeView) => void;
  forge: RoutedForge;
  current: () => boolean;
  unavailable: (message: string) => void;
  /** Shown outside the Forge page, which keeps the Forge commands to itself. */
  scoped?: boolean;
  /** Shown beside the list without being opened, so it is not marked as seen until it is used. */
  preview?: boolean;
}
export const ForgeContext = createContext<Access | null>(null);
export const useForge = () => useContext(ForgeContext)!;

export function useRead(item?: Verify) {
  const { current, forge, reads, unavailable, view, verify = item } = useForge();
  const serial = useRef(0);
  const pending = useRef(false);
  const [busy, showBusy] = useState(false);
  function setBusy(next: boolean) {
    pending.current = next;
    showBusy(next);
  }
  const [error, setError] = useState<{ message: string; code?: string; retry: () => void }>();
  function invalidate() {
    pending.current = false;
    serial.current++;
  }
  useLayoutEffect(() => {
    reads?.add(cancel);
    return () => {
      reads?.delete(cancel);
      invalidate();
    };
  }, [reads]);
  function cancel() {
    serial.current++;
    setBusy(false);
    setError(undefined);
  }
  function read<T>(
    request: (source: ForgeSource, active: () => boolean) => Promise<Outcome<T>>,
    accept: (value: T) => void,
    recover?: (failure: Failure) => boolean,
  ) {
    async function attempt(account = false) {
      if (!current()) return;
      const id = ++serial.current;
      const active = () => serial.current === id && current();
      setBusy(true);
      setError(undefined);
      function problem(message: string, auth: boolean, code?: string) {
        setBusy(false);
        setError({
          message,
          code,
          retry: () => {
            if (active() && !pending.current) void attempt(auth);
          },
        });
      }
      if (account) {
        const checked = await forge.account({ refresh: true });
        if (!active()) return;
        if (!checked.ok) return problem(checked.failure.message, true, checked.failure.code);
        if (checked.value.state !== "signed-in")
          return problem(
            checked.value.message,
            true,
            checked.value.state === "signed-out" ? "forge_signed_out" : "forge_unavailable",
          );
      }
      const result = await request(verify ? checkedSource(forge, verify, active) : forge, active);
      if (!active()) return;
      setBusy(false);
      if (result.ok) return accept(result.value);
      const { code, message } = result.failure;
      if (code === "not_on_forge" && !view.answerUrl)
        return unavailable(problemText(code, "", message));
      if (!recover?.(result.failure))
        problem(message, code === "forge_signed_out" || code === "forge_unavailable", code);
    }
    void attempt();
  }
  return {
    read,
    pending: () => pending.current,
    version: () => serial.current,
    busy,
    error,
    stale: busy || !!error,
    cancel,
    status: busy ? (
      <p role="status">Loading…</p>
    ) : error ? (
      <Problem
        code={error.code}
        message={error.message}
        machine={view.machine}
        retry={error.retry}
        {...(view.answerUrl && { retryLabel: "Retry" })}
      />
    ) : null,
  };
}
