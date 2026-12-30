import type { HubPlace } from "./place";
import { inSentence } from "../machines/name";
import { maxMcpServers, methods, type McpDefinition } from "@whaleshark/protocol";
import { ChevronDown } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { ready, useSource, useSourceState, type SessionSource } from "../sessions";
import { Button } from "../ui/Button";
import { Menu, MenuItem } from "../ui/Menu";
import { Checkbox } from "../ui/Checkbox";
import { Dialog } from "../ui/Dialog";
import { useChanges, current, markLost } from "./changes";
import { withoutStartup } from "./definition";
import { fitsReply, publicDefinition, problems, refusal, scanned, type Found } from "./preview";
import { Review, Text } from "./Review";
import { stale, uncertain, type Target } from "./source";

type Origin = { source: SessionSource; target: Target; name: string; id: string };
type Choice = {
  id: string;
  from: string;
  value: McpDefinition;
  flags?: { name: string; set: boolean }[];
};
type Group = { label: string; entries: (Choice | string)[] };
type Batch = { groups: Group[]; origin?: Origin };
type Phase =
  | { kind: "scan" }
  | { kind: "source" }
  | { kind: "error"; message: string }
  | { kind: "choose" | "review"; batch: Batch; selected: Choice[] }
  | { kind: "saving" | "done"; selected: Choice[]; results: Map<string, string> };

function groups(found: Found[]) {
  const byFile = new Map<string, Group>();
  for (const entry of found) {
    const label = entry.agent + " · " + entry.file;
    const group: Group = byFile.get(label) ?? { label, entries: [] };
    byFile.set(label, group);
    if ("reason" in entry) group.entries.push(entry.reason);
    else {
      const t = entry.transport;
      group.entries.push({
        id: entry.id,
        from: label,
        value: publicDefinition(entry, false)!,
        flags: t.kind === "command" ? t.secretEnv : t.secretHeaders,
      });
    }
  }
  return [...byFile.values()];
}

function Details({ choice }: { choice: Choice }) {
  return (
    <>
      <Review value={choice.value} />
      {choice.flags?.map(({ name, set }) => (
        <p key={name}>
          {name} · {set ? "Has a value" : "Needs a value"}
        </p>
      ))}
    </>
  );
}

export function Transfers({
  hub,
  name,
  id,
  target,
  disabled,
}: {
  hub?: HubPlace;
  name: string;
  id: string;
  target: Target;
  disabled: boolean;
}) {
  const source = useSource();
  const machines = useSourceState()!.machines;
  const store = useChanges();
  const [phase, set] = useState<Phase>();
  const trigger = useRef<HTMLButtonElement>(null);
  const active = useRef<{ target: Target; name: string; opener: HTMLElement } | null>(null);
  useLayoutEffect(
    () => () => {
      active.current = null;
    },
    [],
  );
  function close() {
    active.current = null;
    set(undefined);
  }
  function sameOrigin(origin: Origin) {
    return (
      source.forMachine?.(origin.id) === origin.source &&
      current(origin.source, origin.target) &&
      source.getState()?.machines.some((m) => m.id === origin.id && m.name === origin.name)
    );
  }
  function valid(origin?: Origin) {
    const open = active.current;
    if (!open || open.name !== name || !current(source, open.target)) return false;
    if (
      source.forMachine &&
      !source.getState()?.machines.some((m) => m.id === id && m.name === name)
    )
      return false;
    return !origin || sameOrigin(origin);
  }
  const opener = active.current?.opener;
  const origin = phase && "batch" in phase ? phase.batch.origin : undefined;
  const invalid =
    phase &&
    phase.kind !== "saving" &&
    phase.kind !== "done" &&
    phase.kind !== "error" &&
    !valid(origin);
  useLayoutEffect(() => {
    if (invalid) set({ kind: "error", message: stale });
  }, [invalid]);

  async function scan(opener: HTMLElement) {
    if (!source.scanMcp || active.current || !current(source, target)) return;
    const open = { target, name, opener };
    active.current = open;
    set({ kind: "scan" });
    try {
      const result = await source.scanMcp(target);
      if (active.current !== open) return;
      if (!current(source, target)) return set({ kind: "error", message: stale });
      const found = result.ok && scanned(result.value);
      if (found) {
        set({ kind: "choose", batch: { groups: groups(found) }, selected: [] });
        return;
      }
    } catch {
      return fail();
    }
    fail();
    function fail() {
      if (active.current === open) set({ kind: "error", message: refusal });
    }
  }

  function copy(origin: Origin) {
    if (!valid(origin)) return set({ kind: "error", message: stale });
    const entries: Choice[] = [];
    for (const row of origin.target.directory.servers) {
      const value = publicDefinition(row, true);
      if (!value) return set({ kind: "error", message: refusal });
      entries.push({ id: row.id, from: origin.name, value });
    }
    set({
      kind: "choose",
      batch: { origin, groups: [{ label: origin.name, entries }] },
      selected: [],
    });
  }

  async function submit() {
    if (phase?.kind !== "review" || store.pending.has("") || store.lost.has(target.directory))
      return;
    if (!valid(origin)) return set({ kind: "error", message: stale });
    const open = active.current;
    const { selected } = phase;
    const results = new Map<string, string>();

    store.set("", true);
    set({ kind: "saving", selected, results });
    let failure = stale;
    try {
      if (!origin) {
        const found = selected.map((c) => c.id);
        const result = await source.importMcp!(target, found);
        if (result.ok) {
          if (
            !fitsReply(result.value, 4 * 1024 * 1024) ||
            !methods["mcp.importServers"].result.safeParse(result.value).success
          ) {
            failure = uncertain;
            return;
          }
          const rows = new Map<string, (typeof result.value.servers)[number] | null>();
          for (const row of result.value.servers) rows.set(row.id, rows.has(row.id) ? null : row);
          for (const id of found) {
            const row = rows.get(id);
            if (!row) {
              failure = uncertain;
              continue;
            }
            if ("error" in row) results.set(id, problems[row.error]);
            else if (hub) {
              const share = await hub.change(hub.hub.id, "hub.mcpShare", {
                server: row.server.id,
                computers: null,
              });
              results.set(
                id,
                "message" in share
                  ? "Imported, but only on the hub. Open it there to share it."
                  : "Imported",
              );
            } else results.set(id, "Imported");
          }
        } else
          failure =
            result.failure.code === "uncertain"
              ? uncertain
              : "Import refused. Scan and review again.";
      } else {
        let remaining = maxMcpServers - target.directory.servers.length;
        for (const choice of selected) {
          const directory = source.getState()?.mcp;
          if (
            active.current !== open ||
            !directory ||
            !sameOrigin(origin) ||
            !current(source, { ...target, directory }) ||
            !source.getState()?.machines.some((m) => m.id === id && m.name === name)
          )
            break;
          if (remaining === 0 || directory.servers.length >= maxMcpServers) {
            failure = problems.limit_reached;
            break;
          }
          if (hub) {
            const added = await hub.change(hub.hub.id, "hub.mcpAdd", {
              ...choice.value,
              transport: withoutStartup(choice.value.transport),
              computers: null,
            });
            if ("message" in added) results.set(choice.id, added.message);
            else {
              remaining--;
              results.set(choice.id, "Copied");
            }
            continue;
          }
          const result = await source.changeMcp!(
            { ...target, directory },
            { method: "mcp.add", params: choice.value },
          );
          if (result.ok) {
            remaining--;
            results.set(choice.id, "Copied");
          } else if (result.failure.code === "uncertain") {
            results.set(choice.id, uncertain);
            markLost(source, target, store);
            failure = "Not copied. Check the synced list first.";
            break;
          } else
            results.set(
              choice.id,
              result.failure.message === stale
                ? stale
                : "Copy refused. Check the name and destination limits.",
            );
          if (active.current === open) set({ kind: "saving", selected, results: new Map(results) });
        }
      }
    } catch {
      failure = uncertain;
    } finally {
      if (failure === uncertain) markLost(source, target, store);
      store.set("", false);
      if (active.current === open) {
        for (const choice of selected) if (!results.has(choice.id)) results.set(choice.id, failure);
        set({ kind: "done", selected, results: new Map(results) });
      }
    }
  }
  const choices = machines.filter(
    (m) => source.forMachine && m.id !== id && m.mcp && ready(m.connection),
  );
  const copying = !!origin || phase?.kind === "source";
  return (
    <>
      <Menu
        align="end"
        trigger={
          <Button ref={trigger} variant="quiet" disabled={disabled}>
            Import <ChevronDown aria-hidden className="ml-1 inline size-3.5 text-muted" />
          </Button>
        }
      >
        <MenuItem
          disabled={disabled || !source.scanMcp || !source.importMcp}
          onClick={() => void scan(trigger.current!)}
        >
          From an agent…
        </MenuItem>
        <MenuItem
          disabled={disabled || !choices.length}
          onClick={() => {
            active.current = { target, name, opener: trigger.current! };
            set({ kind: "source" });
          }}
        >
          From another connection…
        </MenuItem>
      </Menu>
      {phase && (
        <Dialog
          open
          title={
            phase.kind === "done"
              ? "Results"
              : phase.kind === "saving"
                ? "Saving servers"
                : copying
                  ? "Copy from another connection"
                  : "Import from an agent"
          }
          size="large"
          finalFocus={() => opener ?? true}
          onOpenChange={(next) => {
            if (!next) close();
          }}
          footer={<Button onClick={close}>{phase.kind === "done" ? "Done" : "Cancel"}</Button>}
        >
          <p>
            To <Text value={name} />
            {hub && " for all your computers"}. Each one is off until you turn it on.
          </p>
          {phase.kind === "source" && !choices.length && (
            <p role="status">No other connection is on.</p>
          )}
          {phase.kind === "source" &&
            choices.map((m) => (
              <Button
                key={m.id}
                onClick={() =>
                  copy({
                    id: m.id,
                    name: m.name,
                    source: source.forMachine!(m.id),
                    target: { connection: m.connection, directory: m.mcp! },
                  })
                }
              >
                From <Text value={m.name} />
              </Button>
            ))}
          {phase.kind === "scan" && <p role="status">Looking at the settings of your agents…</p>}
          {phase.kind === "error" && <p role="alert">{phase.message}</p>}
          {"batch" in phase &&
            (copying ? (
              <p>
                What you see here is copied. Keys and sign-ins are not: enter them again on{" "}
                {inSentence(name)}.
              </p>
            ) : (
              <p>
                The agents keep their own servers, and nothing of them is changed. Values found
                there are saved as keys on {inSentence(name)}, as they are when you import. This
                list is good for ten minutes.
              </p>
            ))}
          {phase.kind === "choose" && (
            <>
              {!phase.batch.groups.some((g) => g.entries.length > 0) && (
                <p role="status">No servers found.</p>
              )}
              {phase.batch.groups.map((g) => (
                <div
                  key={g.label}
                  role="group"
                  aria-label={g.label}
                  className="flex flex-col gap-3"
                >
                  <strong>
                    <Text value={g.label} />
                  </strong>
                  {g.entries.map((entry, i) =>
                    typeof entry === "string" ? (
                      <p key={i}>
                        <Text value={entry} />
                      </p>
                    ) : (
                      <div key={entry.id}>
                        <Checkbox
                          label={
                            <>
                              {entry.value.name} from <Text value={entry.from} />
                            </>
                          }
                          checked={phase.selected.includes(entry)}
                          onCheckedChange={(yes) =>
                            set({
                              ...phase,
                              selected: yes
                                ? [...phase.selected, entry]
                                : phase.selected.filter((c) => c !== entry),
                            })
                          }
                        />
                        <Details choice={entry} />
                      </div>
                    ),
                  )}
                </div>
              ))}
              <Button
                disabled={!phase.selected.length}
                onClick={() => set({ ...phase, kind: "review" })}
              >
                Review
              </Button>
            </>
          )}
          {phase.kind === "review" && (
            <>
              {phase.selected.map((choice) => (
                <div key={choice.id}>
                  From <Text value={choice.from} />
                  <Details choice={choice} />
                </div>
              ))}
              <Button autoFocus onClick={() => set({ ...phase, kind: "choose" })}>
                Back to selection
              </Button>
              <Button variant="primary" onClick={() => void submit()}>
                {copying ? "Confirm copy" : "Confirm import"}
              </Button>
            </>
          )}
          {"results" in phase && (
            <div role="status">
              {phase.selected.map((c) => (
                <p key={c.id}>
                  {c.value.name} from <Text value={c.from} /> ·{" "}
                  {phase.results.get(c.id) ?? "Pending…"}
                </p>
              ))}
            </div>
          )}
        </Dialog>
      )}
    </>
  );
}
