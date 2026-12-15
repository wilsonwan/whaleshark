import { maxMcpServers, type McpDefinition } from "@whaleshark/protocol";
import { useLayoutEffect, useRef, useState } from "react";
import { nameInSentence } from "../machines/sentence";
import { useSource, useSourceState, useConnection } from "../sessions/data";
import { ready } from "../sessions/merged-source";
import type { Project } from "../sessions/model";
import { Button } from "../ui/Button";
import { Actions } from "./Actions";
import { current, markLost, useChanges } from "./changes";
import { definitionDraft, type Draft } from "./draft";
import { repositoryFiles, refusal, type RepositoryFile } from "./preview";
import { Review, Text } from "./Review";
import { stale, uncertain, type Target } from "./source";

type Reading =
  | { kind: "unavailable" }
  | { kind: "reading" }
  | { kind: "error" }
  | { kind: "files"; files: RepositoryFile[] };
type Add = { initial: Draft; from: string; opener: HTMLElement; target: Target };

/** Reads a project's own MCP files on request. The panel goes below the project's row. */
export function useRepository(
  project: Project,
  { id, name: machine }: { id: string; name: string },
) {
  const inSentence = nameInSentence({ id, name: machine });
  const source = useSource();
  const connection = useConnection();
  const directory = useSourceState()?.mcp;
  const store = useChanges();
  const [view, show] = useState<Reading>();
  const [add, edit] = useState<Add>();
  const [notice, report] = useState("");
  const active = useRef<Target | null>(null);
  useLayoutEffect(() => {
    show(undefined);
    edit(undefined);
    report("");
    return () => {
      active.current = null;
    };
  }, [source, connection, project.id, project.path, project.name, machine]);
  const available = ready(connection) && directory && source.repoMcp && source.changeMcp;
  const lost = directory && store.lost.has(directory);
  const blocked =
    !available || lost || store.pending.has("") || directory.servers.length >= maxMcpServers;
  function hide() {
    active.current = null;
    show(undefined);
    report("");
  }
  const shown = !!view && !(view.kind === "unavailable" && available);
  async function read() {
    if (!available || !source.repoMcp || !directory) return show({ kind: "unavailable" });
    const target = (active.current = { connection, directory });
    show({ kind: "reading" });
    try {
      const result = await source.repoMcp(target, project.id);
      if (active.current !== target) return;
      const files = result.ok && repositoryFiles(result.value);
      if (files && current(source, target, project.id)) {
        show({ kind: "files", files });
        return;
      }
    } catch {
      return fail();
    }
    fail();
    function fail() {
      if (active.current === target) show({ kind: "error" });
    }
  }
  function open(entry: McpDefinition, file: string, opener: HTMLElement) {
    if (blocked || !directory) return;
    const initial = definitionDraft(entry);
    edit({ initial, from: project.name + " · " + file, opener, target: { connection, directory } });
    report("");
  }
  const panel = (shown || add) && (
    <div className="flex flex-col items-start gap-2 px-3.5 pb-2.5 text-small">
      {shown && !available && <p>MCP preview unavailable on this machine.</p>}
      {view && view.kind !== "unavailable" && (
        <>
          <p>
            Whaleshark never starts servers from this file. Add creates an independent definition.
            Enter secrets on this machine after saving.
          </p>
          {view.kind === "reading" && <p role="status">Reading repository MCP files…</p>}
          {view.kind === "error" && <p role="alert">{refusal}</p>}
          {view.kind === "files" &&
            (!view.files.length ? (
              <p role="status">No repository MCP files found.</p>
            ) : (
              view.files.map((file, i) => (
                <div
                  key={i}
                  role="group"
                  aria-label={file.file}
                  className="flex w-full flex-col gap-2"
                >
                  <strong>
                    <Text value={file.file} />
                  </strong>
                  {"reason" in file ? (
                    <p>
                      <Text value={file.reason} />
                    </p>
                  ) : !file.servers.length ? (
                    <p>No servers found.</p>
                  ) : (
                    file.servers.map((row, index) => (
                      <div key={index}>
                        <Review value={row} />
                        <Button
                          aria-label={
                            "Add to my servers: " +
                            row.name +
                            " from " +
                            file.file +
                            " in " +
                            project.name +
                            " on " +
                            inSentence
                          }
                          disabled={blocked}
                          onClick={(e) => open(row, file.file, e.currentTarget)}
                        >
                          Add to my servers
                        </Button>
                      </div>
                    ))
                  )}
                </div>
              ))
            ))}
          {notice && <p role="status">{notice}</p>}
          {lost && (
            <p role="status">
              {uncertain}{" "}
              {source.reloadDirectory && (
                <Button onClick={source.reloadDirectory}>Reload directory</Button>
              )}
            </p>
          )}
        </>
      )}
      {add && (
        <Actions
          machine={machine}
          selection={{ kind: "edit", initial: add.initial, from: add.from }}
          opener={add.opener}
          close={() => edit(undefined)}
          conflict={!current(source, add.target, project.id) || !!lost}
          run={async (action, signal) => {
            if (
              !source.changeMcp ||
              action.method !== "mcp.add" ||
              blocked ||
              store.pending.has("") ||
              store.lost.has(add.target.directory) ||
              !current(source, add.target, project.id) ||
              !source
                .getState()
                ?.projects.some((p) => p.id === project.id && p.path === project.path)
            )
              return stale;
            store.set("", true);
            try {
              const result = await source.changeMcp(add.target, action);
              if (!result.ok) {
                if (result.failure.code === "uncertain") markLost(source, add.target, store);
                else return "Could not add this server. Check the name and destination limits.";
              } else if (!signal.aborted) report("Server added. Status follows directory sync.");
            } catch {
              markLost(source, add.target, store);
            } finally {
              store.set("", false);
            }
          }}
        />
      )}
    </div>
  );
  return {
    label: "MCP file in this repository for " + project.name + " on " + inSentence,
    shown,
    toggle: () => (shown ? hide() : void read()),
    panel,
  };
}
