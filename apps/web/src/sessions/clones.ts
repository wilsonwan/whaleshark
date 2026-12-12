import type { SessionSource } from "./data";
import { cloneAddress, entryPath, methods, type Clone, type Params } from "@whaleshark/protocol";
import { failed, ok, type Failure, type Outcome } from "./project-actions";

export type { Clone };
export type CloneInput = Params<"projects.clone">;
export const unknownClone = "The clone outcome is unknown. Check Projects for recent clones.";

export function checkClone({
  url,
  parent,
  name: edited,
}: Omit<CloneInput, "name"> & { name?: string }) {
  url = url.trim();
  const address = cloneAddress(url);
  const suggested =
    "path" in address
      ? address.path
          .replace(/\/+$/, "")
          .split("/")
          .at(-1)!
          .replace(/\.git$/, "")
      : "";
  const name = edited ?? suggested;
  const parsed = methods["projects.clone"].params.safeParse({ url, parent, name });
  const invalid = (field: string) =>
    !parsed.success && parsed.error.issues.some((issue) => issue.path[0] === field);
  const destination = entryPath(parent, name);
  return {
    name,
    suggested,
    destination,
    input: parsed.success && "path" in address ? parsed.data : null,
    urlError: "error" in address ? address.error : null,
    nameError: invalid("name")
      ? "Use one folder name of 1 to 255 UTF-8 bytes, without a slash, control character or leading dash. Choose a name other than . or .."
      : null,
    parentError: invalid("parent")
      ? "Choose an absolute folder path of up to 4,096 characters."
      : null,
  };
}

export interface CloneSnapshot {
  target: object;
  revision: number;
  clones: readonly Clone[];
  current: boolean;
  failure: Failure | null;
  dismissed: ReadonlySet<string>;
  stops: ReadonlyMap<string, "waiting" | Failure>;
}

const empty = (): CloneSnapshot => ({
  target: {},
  revision: 0,
  clones: [],
  current: false,
  failure: null,
  dismissed: new Set(),
  stops: new Map(),
});

export function cloneStore(cancel: SessionSource["cancelClone"]) {
  let snapshot = empty();
  const listeners = new Set<() => void>();
  function publish(change: Partial<CloneSnapshot>) {
    snapshot = { ...snapshot, ...change };
    for (const listener of listeners) listener();
  }
  function replace(clones: readonly Clone[]) {
    const dismissed = new Set<string>();
    const stops = new Map<string, "waiting" | Failure>();
    for (const job of clones) {
      if (job.state !== "running" && snapshot.dismissed.has(job.id)) dismissed.add(job.id);
      const stop = snapshot.stops.get(job.id);
      if (job.state === "running" && stop) stops.set(job.id, stop);
    }
    publish({
      clones,
      current: true,
      failure: null,
      revision: snapshot.revision + 1,
      dismissed,
      stops,
    });
  }

  let generation = 0;
  return {
    replace,
    reset(switched: boolean) {
      generation++;
      publish(switched ? empty() : { current: false, failure: null, stops: new Map() });
    },
    fail(failure: Failure) {
      publish({ current: false, failure });
    },
    close() {
      generation++;
      snapshot = empty();
      listeners.clear();
    },
    actions: {
      getClones: () => snapshot,
      subscribeClones(listener: () => void) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      dismissClone(id: string) {
        if (snapshot.clones.some((job) => job.id === id && job.state !== "running"))
          publish({ dismissed: new Set(snapshot.dismissed).add(id) });
      },
      async cancelClone(id: string): Promise<Outcome<void>> {
        if (!snapshot.current) return failed("Wait for current clone information.");
        if (
          snapshot.stops.get(id) === "waiting" ||
          !snapshot.clones.some((job) => job.id === id && job.state === "running")
        )
          return ok(undefined);
        const sent = generation;
        publish({ stops: new Map(snapshot.stops).set(id, "waiting") });
        const result = await cancel(id);
        if (sent === generation && snapshot.stops.has(id)) {
          const stops = new Map(snapshot.stops);
          if (result.ok) stops.delete(id);
          else stops.set(id, result.failure);
          publish({ stops });
        }
        return result;
      },
    },
  };
}
