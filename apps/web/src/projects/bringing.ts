import {
  addressKey,
  errorCode,
  folderNameSchema,
  gitHubRepositoriesFeature,
  maxRunningClones,
  missingProjectFolderText,
  readAddress,
  repositoryAddress,
  sameRepository,
  sharedProjectsFeature,
  type Params,
} from "@whaleshark/protocol";
import { useSyncExternalStore } from "react";
import {
  appFailures,
  type Clone,
  type ConnectionStatus,
  type Failure,
  type Outcome,
  type SessionSource,
} from "../sessions";

const storageKey = "whaleshark.projects-to-bring";

/** A project of other computers that a person wants on one more, until it is there. */
export interface Bringing {
  machine: string;
  /** The `sharedKey` of the project. */
  key: string;
  name: string;
  what: Params<"projects.bring">;
  clone?: string;
  /** Why it did not come. It then waits for the person. */
  failure?: Failure;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

function readWhat(value: unknown): Bringing["what"] | undefined {
  if (!isObject(value)) return undefined;
  if (typeof value.address === "string" && readAddress(value.address))
    return { address: value.address };
  const folder = folderNameSchema.safeParse(value.folder);
  return folder.success ? { folder: folder.data } : undefined;
}

function readStored(text: string | null): Bringing[] {
  let stored: unknown;
  try {
    stored = JSON.parse(text ?? "[]");
  } catch {
    return [];
  }
  if (!Array.isArray(stored)) return [];
  return stored.flatMap((entry: unknown): Bringing[] => {
    if (!isObject(entry)) return [];
    const { machine, key, name, failure } = entry;
    const what = readWhat(entry.what);
    if (typeof machine !== "string" || typeof key !== "string" || typeof name !== "string" || !what)
      return [];
    const message = isObject(failure) ? failure.message : undefined;
    const code = isObject(failure) && typeof failure.code === "string" ? failure.code : undefined;
    return [
      {
        machine,
        key,
        name,
        what,
        ...(typeof entry.clone === "string" && { clone: entry.clone }),
        ...(typeof message === "string" && {
          failure: { message, ...(code !== undefined && { code }) },
        }),
      },
    ];
  });
}

const listeners = new Set<() => void>();
/** What storage did not take. It holds until the window closes. */
let unsaved: readonly Bringing[] | undefined;
let shown: { text: string | null; list: readonly Bringing[] } = { text: null, list: [] };
interface Asked {
  connection: unknown;
  clone?: string;
  /** Whether that clone was in the list of its computer. It can end and leave the list. */
  isListed?: boolean;
  /** Whether the computer already runs as many clones as it can. */
  waits?: boolean;
}

/** What was asked for since the app started. It counts for the connection it was asked on. */
const asked = new Map<string, Asked>();

const idOf = ({ machine, key }: Pick<Bringing, "machine" | "key">) => `${machine} ${key}`;

function read(): readonly Bringing[] {
  if (unsaved) return unsaved;
  let text: string | null = null;
  try {
    text = localStorage.getItem(storageKey);
  } catch {
    return shown.list;
  }
  if (text !== shown.text) shown = { text, list: readStored(text) };
  return shown.list;
}

function publish() {
  for (const listener of listeners) listener();
}

function write(list: readonly Bringing[]) {
  try {
    if (list.length) localStorage.setItem(storageKey, JSON.stringify(list));
    else localStorage.removeItem(storageKey);
    unsaved = undefined;
  } catch {
    unsaved = list;
  }
  publish();
}

globalThis.addEventListener?.("storage", ({ key }) => {
  if (key === null || key === storageKey) publish();
});

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const useBringing = () => useSyncExternalStore(subscribe, read, read);

/** What brings the project of an entry to another computer, or null for one that nothing can. */
export function wayToBring({
  sharedKey,
  address,
  apart,
}: {
  sharedKey?: string;
  address?: string;
  apart?: boolean;
}): Pick<Bringing, "key" | "what"> | null {
  const parts = address === undefined ? null : readAddress(address);
  if (parts) return { key: addressKey(parts), what: { address: address! } };
  if (sharedKey === undefined || apart) return null;
  const folder = folderNameSchema.safeParse(sharedKey.slice(sharedKey.indexOf(":") + 1));
  return sharedKey.startsWith("folder:") && folder.success
    ? { key: sharedKey, what: { folder: folder.data } }
    : null;
}

/** Begins at once on a computer that is connected, and on any other as soon as it is back. */
export function bringTo(
  machines: readonly string[],
  project: { name: string; sharedKey?: string; address?: string; apart?: boolean },
) {
  const way = wayToBring(project);
  if (!way || !machines.length) return;
  const added = machines.map((machine): Bringing => ({ machine, name: project.name, ...way }));
  const ids = new Set(added.map(idOf));
  for (const id of ids) asked.delete(id);
  write([...read().filter((entry) => !ids.has(idOf(entry))), ...added]);
}

/** Tries once more to bring one that failed. */
export function bringAgain(entry: Bringing) {
  asked.delete(idOf(entry));
  change(entry, ({ failure: _failure, clone: _clone, ...rest }) => rest);
}

export function stopBringing(entry: Pick<Bringing, "machine" | "key">) {
  asked.delete(idOf(entry));
  if (read().some((other) => idOf(other) === idOf(entry)))
    write(read().filter((other) => idOf(other) !== idOf(entry)));
}

/** The entry that a clone on a computer works for. */
export const bringingBy = (machine: string, clone: Clone): Bringing | undefined =>
  read().find((entry) => entry.machine === machine && isBroughtBy(entry, clone));

export function isBroughtBy({ key }: Bringing, { url }: Clone) {
  const address = readAddress(url);
  return address !== null && addressKey(address) === key;
}

function change(entry: Bringing, next: (now: Bringing) => Bringing) {
  write(read().map((other) => (idOf(other) === idOf(entry) ? next(other) : other)));
}

const isLost = (message: string) =>
  message === appFailures.not_connected || message === appFailures.connection_lost;

const connectionOf = (status: ConnectionStatus) =>
  status.source === "server" && status.state.state === "connected"
    ? status.state.connection
    : status.source;

/** An earlier server cannot look for the project itself, except for clones of GitHub. */
async function bringToEarlier(
  source: SessionSource,
  { what: { address }, name }: Bringing,
  features: readonly string[],
): Promise<Outcome<{ project: string } | { clone: string }>> {
  if (address === undefined || !features.includes(gitHubRepositoriesFeature))
    return {
      ok: false,
      failure: { message: `The server there needs an update before it can add ${name}.` },
    };
  const wanted = repositoryAddress(address);
  if (wanted && "gitHub" in wanted && wanted.gitHub) {
    const { gitHub } = wanted;
    const known = await source.projectRepositories();
    if (!known.ok) return known;
    const here = known.value.find((repository) => sameRepository(repository, gitHub));
    if (here) return { ok: true, value: { project: here.project } };
  }
  const begun = await source.startClone({ url: address });
  return begun.ok ? { ok: true, value: { clone: begun.value } } : begun;
}

async function ask(source: SessionSource, entry: Bringing) {
  const id = idOf(entry);
  const status = source.getConnection();
  const connection = connectionOf(status);
  asked.set(id, { connection });
  const features =
    status.source === "server" && status.state.state === "connected" ? status.state.features : null;
  const outcome =
    features === null || features.includes(sharedProjectsFeature)
      ? await source.bringProject(entry.what)
      : await bringToEarlier(source, entry, features);
  if (asked.get(id)?.connection !== connection) return;
  if (outcome.ok) {
    if ("project" in outcome.value) return stopBringing(entry);
    const { clone } = outcome.value;
    asked.set(id, { connection, clone });
    return change(entry, (now) => ({ ...now, clone }));
  }
  const { failure } = outcome;
  if (isLost(failure.message)) return;
  if (failure.code === errorCode.tooManyClones) {
    asked.set(id, { connection, waits: true });
    return;
  }
  asked.delete(id);
  const missing = entry.what.folder !== undefined && failure.code === errorCode.notFound;
  change(entry, (now) => ({
    ...now,
    failure: missing ? { ...failure, message: missingProjectFolderText(entry.name) } : failure,
  }));
}

/**
 * Goes on with everything that a connected computer is to get. `clones` are those of the computer,
 * and `keys` belong to the projects it has. Call it after any change of these.
 */
export function goOn(
  source: SessionSource,
  machine: string,
  clones: readonly Clone[] | undefined,
  keys: ReadonlySet<string>,
) {
  const connection = connectionOf(source.getConnection());
  const running = (clones ?? []).filter(({ state }) => state === "running").length;
  for (const entry of read()) {
    if (entry.machine !== machine) continue;
    if (keys.has(entry.key)) {
      stopBringing(entry);
      continue;
    }
    if (entry.failure) continue;
    let now = asked.get(idOf(entry));
    if (now?.connection !== connection) {
      if (entry.clone === undefined) {
        void ask(source, entry);
        continue;
      }
      now = { connection, clone: entry.clone, isListed: true };
      asked.set(idOf(entry), now);
    }
    if (now.clone === undefined) {
      if (now.waits && running < maxRunningClones) void ask(source, entry);
      continue;
    }
    if (!clones) continue;
    const clone = clones.find(({ id }) => id === now.clone);
    if (clone?.state === "failed") {
      const { code, message } = clone;
      asked.delete(idOf(entry));
      change(entry, (before) => ({ ...before, failure: { code, message } }));
    } else if (clone?.state === "cancelled" || clone?.state === "done") stopBringing(entry);
    else if (clone) now.isListed = true;
    else if (now.isListed) void ask(source, entry);
  }
}

export function resetBringing() {
  asked.clear();
  unsaved = undefined;
  write([]);
}
