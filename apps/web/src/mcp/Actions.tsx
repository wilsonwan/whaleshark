import { inSentence } from "../machines/name";
import type { McpServer } from "@whaleshark/protocol";
import { useLayoutEffect, useRef, useState } from "react";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { credentialLabel, Password, type Credential } from "./Credentials";
import type { Draft } from "./draft";
import { Editor } from "./Editor";
import type { Offer } from "./Offers";
import { Review, Text } from "./Review";
import { definition } from "./definition";
import type { HubAdd, HubPlace, LocalAdd } from "./place";
import { stale, type Action, type Change, type SignIn, type Progress } from "./source";

export type Selection =
  | { kind: "edit"; row?: McpServer; initial?: Draft; from?: string }
  | { kind: "offer"; row: McpServer; offer: Offer }
  | { kind: "set" | "clear"; row: McpServer; credential: Credential }
  | { kind: "remove" | "signIn" | "signOut"; row: McpServer };

const stages: Record<Progress, string> = {
  starting: "Starting sign-in…",
  confirming: "Check the addresses of the sign-in in the window that opened.",
  waiting: "Continue in your browser",
  exchanging: "Completing sign-in…",
};

export function Actions({
  selection,
  machine,
  place,
  conflict,
  close,
  run,
  opener,
}: {
  selection: Selection;
  machine: string;
  place?: HubPlace;
  conflict: boolean;
  close: () => void;
  run: (action: Action | HubAdd | LocalAdd, signal: AbortSignal) => Promise<string | undefined>;
  opener: HTMLElement | null;
}) {
  const { row, kind } = selection;
  const [error, report] = useState("");
  const [busy, wait] = useState(false);
  const [stage, progress] = useState<Progress>("starting");
  const active = useRef<AbortController | null>(null);
  const [invalid, invalidate] = useState(false);
  function cancel() {
    active.current?.abort();
    active.current = null;
    close();
  }
  useLayoutEffect(
    () => () => {
      active.current?.abort();
      active.current = null;
    },
    [],
  );
  useLayoutEffect(() => {
    if (conflict && (!busy || kind === "signIn")) {
      active.current?.abort();
      active.current = null;
      invalidate(true);
    }
  }, [conflict, kind, busy]);
  function send(action: Change | HubAdd | LocalAdd | Omit<SignIn, "signal">) {
    if (active.current || invalid || conflict) return;
    const controller = new AbortController();
    active.current = controller;
    wait(true);
    report("");
    void run(
      action.method === "signIn" ? { ...action, signal: controller.signal } : action,
      controller.signal,
    ).then((message) => {
      if (active.current !== controller) return;
      active.current = null;
      wait(false);
      if (!message) close();
      else if (message === stale) invalidate(true);
      else report(message);
    });
  }
  const titles = {
    edit: row ? "Edit server" : "Add server",
    offer: "Change who gets it",
    set: "Set the key",
    clear: "Clear the key",
    remove: "Remove server",
    signIn: "Sign in",
    signOut: "Sign out",
  };
  return (
    <Dialog
      open
      size="large"
      title={titles[kind]}
      onOpenChange={(open) => {
        if (!open) cancel();
      }}
      finalFocus={() => opener ?? true}
      footer={<Button onClick={cancel}>{invalid ? "Reload" : "Cancel"}</Button>}
    >
      <p>
        {selection.kind === "edit" && selection.from && (
          <>
            From <Text value={selection.from} /> ·{" "}
          </>
        )}
        Connection <Text value={machine} />
        {row && (
          <>
            {" "}
            · Server <Text value={row.name} />
          </>
        )}
      </p>
      {invalid ? (
        <p role="alert">{stale}</p>
      ) : (
        <>
          {kind === "edit" ? (
            <Editor
              initial={selection.initial}
              old={row}
              place={row || selection.initial ? undefined : place}
              shared={!!place?.isHub && place.hub.shared?.some((one) => one.server === row?.id)}
              busy={busy}
              send={send}
            />
          ) : (
            <>
              <Review value={definition(selection.row)} />
              {kind === "offer" && (
                <>
                  <p>
                    Change <Text value={selection.offer.title} />
                  </p>
                  <Button disabled={busy} onClick={() => send(selection.offer.change)}>
                    Confirm
                  </Button>
                </>
              )}
              {kind === "remove" && (
                <>
                  <p>
                    Agents lose access immediately. Any running server processes stop. Its saved
                    keys and your choices by folder and agent will no longer be used.
                  </p>
                  <Button
                    disabled={busy}
                    onClick={() => send({ method: "mcp.remove", params: { id: selection.row.id } })}
                  >
                    Confirm removal
                  </Button>
                </>
              )}
              {(kind === "set" || kind === "clear") && (
                <>
                  <p>
                    Key <Text value={credentialLabel(selection.credential)} />
                    {selection.credential.kind === "oauth" && " · Changing it signs you out."}
                  </p>
                  {kind === "set" ? (
                    <Password credential={selection.credential} busy={busy} send={send} />
                  ) : (
                    <Button
                      disabled={busy}
                      onClick={() =>
                        send({
                          method: "mcp.setSecret",
                          params: { ...selection.credential, value: null },
                        })
                      }
                    >
                      Confirm clearing
                    </Button>
                  )}
                </>
              )}
              {kind === "signOut" && (
                <>
                  <p>
                    Sign out for all agents on <Text value={inSentence(machine)} />. Keys you typed
                    stay saved.
                  </p>
                  <Button
                    disabled={busy}
                    onClick={() =>
                      send({ method: "mcp.signOut", params: { server: selection.row.id } })
                    }
                  >
                    Confirm sign out
                  </Button>
                </>
              )}
              {kind === "signIn" &&
                (busy ? (
                  <p role="status">{stages[stage]} · You have ten minutes.</p>
                ) : (
                  <>
                    <p>
                      Your browser opens. If a window asks first, check that the addresses in it are
                      the ones you expect.
                    </p>
                    <Button
                      onClick={() =>
                        send({
                          method: "signIn",
                          server: selection.row.id,
                          progress,
                        })
                      }
                    >
                      Start sign-in
                    </Button>
                  </>
                ))}
            </>
          )}
          {busy && kind !== "signIn" && <p role="status">Saving…</p>}
          {error && (
            <p role="alert" className="text-error">
              <Text value={error} />
            </p>
          )}
        </>
      )}
    </Dialog>
  );
}
