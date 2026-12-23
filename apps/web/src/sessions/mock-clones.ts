import {
  cloneAddress,
  cloneFolderName,
  entryPath,
  maxEndedClones,
  maxRunningClones,
  methods,
  type Clone,
} from "@whaleshark/protocol";
import { checkClone, cloneStore, type CloneInput } from "./clones";
import type { SessionSource } from "./data";
import { failed, ok, type Outcome } from "./project-actions";

type Running = Extract<Clone, { state: "running" }>;
type Ended = Exclude<Clone, Running>;

interface CloneFolders {
  checkParent(path?: string): Outcome<string>;
  occupied(path: string): boolean;
  checkout(parent: string, name: string): boolean;
}

const stagingPrefix = ".whaleshark-clone-";

function stagingFolder(name: string) {
  return (
    name.startsWith(stagingPrefix) &&
    methods["clones.cancel"].params.safeParse({ clone: name.slice(stagingPrefix.length) }).success
  );
}

export function mockClones(folders: CloneFolders, directoryFull: () => boolean) {
  const running = new Map<string, Running>();
  const publishing = new Set<string>();
  const ended: Ended[] = [];
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const store = cloneStore(async (id) => {
    const job = running.get(id);
    if (job && !publishing.has(id)) finish({ ...job, state: "cancelled", endedAt: Date.now() });
    return ok(undefined);
  });
  function publish() {
    store.replace([...Array.from(running.values()).reverse(), ...ended]);
  }
  function finish(job: Ended) {
    clearTimeout(timers.get(job.id));
    timers.delete(job.id);
    publishing.delete(job.id);
    running.delete(job.id);
    ended.unshift(job);
    ended.length = Math.min(ended.length, maxEndedClones);
    publish();
  }
  publish();

  const taken = (path: string) =>
    folders.occupied(path) ||
    [...running.values()].some((job) => entryPath(job.parent, job.name) === path);

  function freeName(parent: string, name: string) {
    let free = name;
    for (let count = 2; taken(entryPath(parent, free)); count++) free = `${name}-${count}`;
    return free;
  }

  async function start(
    values: CloneInput,
    add: SessionSource["addProject"],
  ): Promise<Outcome<string>> {
    const checked = checkClone(values);
    if (!checked.input)
      return failed(
        checked.urlError ?? checked.nameError ?? checked.parentError!,
        checked.urlError ? "invalid_url" : "invalid_params",
      );
    const { url } = checked.input;
    const address = cloneAddress(url);
    const script = "path" in address ? cloneFolderName(address.path) : "";
    const parent = folders.checkParent(values.parent);
    if (!parent.ok) return parent;
    const name = values.name ?? freeName(parent.value, script);
    const path = entryPath(parent.value, name);
    const id = crypto.randomUUID();
    const template = entryPath(parent.value, stagingPrefix + id + "/template");
    if ([path, template].some((value) => new TextEncoder().encode(value).length >= 4096))
      return failed("The clone needs a shorter folder path.", "not_allowed");
    if (path.split("/").some(stagingFolder))
      return failed("Choose a destination outside temporary clone folders.", "not_allowed");
    if (taken(path))
      return failed("This name is already in use. Choose another folder name.", "already_exists");
    if (directoryFull())
      return failed(
        "The server already holds its maximum number of projects.",
        "too_many_projects",
      );
    if (running.size >= maxRunningClones)
      return failed("Two clones are already running. Wait for one to finish.", "too_many_clones");
    const job: Running = {
      id,
      url,
      name,
      parent: parent.value,
      state: "running",
      phase: "connecting",
      percent: null,
      received: null,
      startedAt: Date.now(),
      endedAt: null,
      project: null,
      code: null,
      message: null,
    };
    running.set(id, job);
    publish();
    async function step() {
      const current = running.get(id);
      if (!current) return;
      if (script === "restricted") {
        finish({
          ...current,
          state: "failed",
          endedAt: Date.now(),
          code: "authentication_failed",
          message:
            "There is no such public repository on GitHub. If it is private, sign in to GitHub first.",
        });
        return;
      }
      const percent = (current.percent ?? 0) + 25;
      const next: Running = {
        ...current,
        phase: percent === 100 ? "checking-out" : "receiving",
        percent,
        received: percent * 1024,
      };
      if (percent < 100) {
        running.set(id, next);
        publish();
        if (script !== "wait") schedule();
        return;
      }
      if (!folders.checkout(job.parent, name)) {
        finish({
          ...next,
          state: "failed",
          endedAt: Date.now(),
          code: "already_exists",
          message: "The destination is now in use.",
        });
        return;
      }
      publishing.add(id);
      const added = script === "failed-add" ? null : await add(path);
      const endedAt = Date.now();
      if (added?.ok) finish({ ...next, state: "done", project: added.value.id, endedAt });
      else
        finish({
          ...next,
          state: "failed",
          endedAt,
          code: "failed",
          message:
            "The project could not be added. The complete clone remains in the requested folder.",
        });
    }
    function schedule() {
      timers.set(
        id,
        setTimeout(() => void step(), 750),
      );
    }
    schedule();
    return ok(id);
  }
  return { ...store.actions, start, retryClones() {} };
}
