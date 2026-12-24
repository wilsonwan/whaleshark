import {
  folderKey,
  followedLists,
  serverSettingName,
  sharedProjectsFeature,
} from "@whaleshark/protocol";
import { expect, test } from "vite-plus/test";
import { createKept } from "../saved-settings";
import type { ConnectionStatus, Project } from "../sessions";
import { forgetUnused, keysInUse } from "./forget-unused";

const day = 24 * 60 * 60 * 1000;

function memoryStorage(): Storage {
  const items = new Map<string, string>();
  return {
    get length() {
      return items.size;
    },
    key: (index) => [...items.keys()][index] ?? null,
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, value),
    removeItem: (key) => void items.delete(key),
    clear: () => items.clear(),
  };
}

const computer = (features: string[], live = true) => {
  const connection: ConnectionStatus = {
    source: "server",
    state: {
      state: "connected",
      machine: "office",
      socket: "",
      connection: 1,
      server: { name: "office", version: "" },
      features,
      protocol: 1,
    },
    machine: "office",
    live,
    tooOld: false,
  };
  return { active: true, connection };
};

const project: Project = {
  id: "p1",
  machine: "office",
  name: "atlas",
  path: "/work/atlas",
  trust: "ask",
  sharedKey: "github.com/acme/atlas",
};
const waiting = {
  machine: "shelf",
  key: folderKey("notes"),
  name: "notes",
  what: { folder: "notes" },
};

test("only with every computer connected and able to tell are the projects in use known", () => {
  const office = computer([sharedProjectsFeature]);
  expect(keysInUse([office], [project], [waiting])).toEqual(
    new Set(["github.com/acme/atlas", "folder:notes"]),
  );
  expect(keysInUse([], [project], [])).toBeUndefined();
  expect(keysInUse([office, { ...office, active: false }], [project], [])).toBeUndefined();
  expect(keysInUse([office, computer([])], [project], [])).toBeUndefined();
  expect(
    keysInUse([office, computer([sharedProjectsFeature], false)], [project], []),
  ).toBeUndefined();
});

test("what was shared about a project on no computer goes after a month, and its removal after half a year", () => {
  let now = 1_000 * day;
  const storage = memoryStorage();
  const own = createKept(
    () => storage,
    () => now,
  );
  const gone = serverSettingName(followedLists.projectNames, "github.com/acme/gone");
  const used = serverSettingName(followedLists.projectNames, "github.com/acme/atlas");
  own.change(gone, "Gone");
  own.change(used, "Maps");
  own.change("theme", "dark");
  const keys = new Set(["github.com/acme/atlas"]);
  forgetUnused(own, keys);
  expect(own.get(gone)?.value).toBe("Gone");

  now += 31 * day;
  forgetUnused(own, keys);
  expect(own.get(gone)).toMatchObject({ value: null, stamp: { at: now } });
  expect(own.get(used)?.value).toBe("Maps");
  expect(own.get("theme")?.value).toBe("dark");

  now += 181 * day;
  forgetUnused(own, keys);
  expect(own.names()).not.toContain(gone);
});
