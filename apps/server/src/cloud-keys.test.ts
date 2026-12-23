import { randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { openCloudKeys } from "./cloud-keys.ts";
import { CloudAccess } from "./dictation/cloud-access.ts";
import { setupConnection, setupHandlers } from "./test-connection.ts";

let dataDir: string;
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "cloud-keys-"));
});
afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

const logs: string[] = [];
const open = () => openCloudKeys(dataDir, (line) => logs.push(line));
const directions = [
  ["dictation", "readAloud"],
  ["readAloud", "dictation"],
] as const;

test.each(directions)("a key of %s serves %s until it goes", (from, to) => {
  const keys = open();
  const changed = vi.fn();
  keys[to].onOtherChange(changed);
  for (const service of ["xai", "groq", "openrouter"] as const) {
    expect(keys[to].sharing(service)).toBeUndefined();
    for (const key of [randomUUID(), randomUUID()]) {
      keys[from].set(service, key);
      expect(keys[to].read(service) === key).toBe(true);
      expect(open()[to].read(service) === key).toBe(true);
    }
    expect([keys[from].sharing(service), keys[to].sharing(service)]).toEqual(["lent", "borrowed"]);
    keys[from].remove(service);
    expect(keys[to].read(service)).toBeUndefined();
    expect(keys[from].sharing(service)).toBeUndefined();
  }
  expect(changed).toHaveBeenCalledTimes(9);
});

test.each(directions)("a custom address and a company of one feature share nothing", (from, to) => {
  const keys = open();
  const changed = vi.fn();
  keys[to].onOtherChange(changed);
  for (const service of ["custom", "openai", "elevenlabs"] as const) {
    keys[from].set(service, randomUUID());
    expect(keys[to].read(service)).toBeUndefined();
    expect(keys[from].sharing(service)).toBeUndefined();
    keys[from].remove(service);
  }
  expect(changed).not.toHaveBeenCalled();
});

test.each(directions)("two different keys stay apart, also when that of %s goes", (one, other) => {
  const keys = open();
  const [first, second] = [randomUUID(), randomUUID()];
  keys[one].set("groq", first);
  keys[other].set("groq", second);
  const again = open();
  expect(again[one].read("groq") === first).toBe(true);
  expect(again[other].read("groq") === second).toBe(true);
  expect(again[one].sharing("groq")).toBe("separate");
  again[one].remove("groq");
  expect(again[one].read("groq") === second).toBe(true);
});

test.each(directions)("%s cannot remove the key it has from %s", (from, to) => {
  const keys = open();
  keys[to].set("groq", randomUUID());
  expect(() => keys[from].remove("groq")).toThrow(
    `The key for Groq is kept in ${to === "dictation" ? "Dictation" : "Read aloud"} settings. Remove it there.`,
  );
  expect(keys[to].sharing("groq")).toBe("lent");
});

test("the same key is kept once: typed twice, or copied by an earlier version", () => {
  const key = randomUUID();
  const folder = join(dataDir, "read-aloud", "cloud");
  new CloudAccess(join(dataDir, "dictation"), "dictation", () => {}).setKey("groq", key);
  new CloudAccess(folder, "reading aloud", () => {}).setKey("groq", key);
  const keys = open();
  expect(readdirSync(join(folder, "keys"))).toEqual([]);
  expect(keys.readAloud.read("groq") === key).toBe(true);
  keys.readAloud.set("groq", key);
  expect(keys.readAloud.sharing("groq")).toBe("lent");
  expect(readdirSync(join(dataDir, "dictation", "keys"))).toEqual([]);
});

test.each(directions)("allowing a company for %s does not allow it for %s", (one, other) => {
  const keys = open();
  keys[one].set("groq", randomUUID());
  keys[one].access.consent("groq", null, true, "2026-01-01T00:00:00.000Z");
  expect(keys[one].access.consented("groq", null)).toBe(true);
  expect(keys[other].access.consented("groq", null)).toBe(false);
});

test("a key is never logged", () => {
  const key = randomUUID();
  const keys = open();
  keys.dictation.set("groq", key);
  keys.readAloud.read("groq");
  expect(logs.join("\n").includes(key)).toBe(false);
});

test("a key typed for one feature shows up in what the other tells its apps", () => {
  const client = setupConnection({ handlers: setupHandlers({ dataDir }) });
  client.hello();
  client.request(1, "dictation.subscribe", {});
  client.request(2, "readAloud.subscribe", {});
  const last = (name: string) =>
    client.sent.findLast((message) => message.type === "event" && message.name === name);
  client.request(3, "dictation.setKey", { provider: "groq", key: "example" });
  expect(last("readAloud.changed")).toMatchObject({
    data: {
      cloud: {
        services: expect.arrayContaining([
          expect.objectContaining({ id: "groq", keySharing: "borrowed", consented: false }),
        ]) as unknown,
      },
    },
  });
  client.request(4, "dictation.removeKey", { provider: "groq" });
  client.request(5, "readAloud.setKey", { service: "xai", key: "example" });
  expect(last("dictation.changed")).toMatchObject({
    data: {
      cloud: {
        providers: expect.arrayContaining([
          expect.objectContaining({ id: "xai", keySharing: "borrowed", consented: false }),
          expect.objectContaining({ id: "groq", keySet: false }),
        ]) as unknown,
      },
    },
  });
});
