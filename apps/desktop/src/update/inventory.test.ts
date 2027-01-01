import { createHash } from "node:crypto";
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { testSignature } from "../../../../scripts/test-release-signature";
import {
  checkInventory,
  inventoryName,
  inventoryPath,
  removePayload,
  removePartial,
  verifyInventory,
  verifyInventorySync,
  verifyPackage,
  writeInventory,
} from "./inventory";

const key = testSignature(Buffer.alloc(0)).keyText;
const version = "999.999.999";
const list = JSON.stringify({
  version,
  files: Object.fromEntries(
    ["arm64", "x64"].map((arch) => [
      "linux-" + arch,
      {
        name: "whaleshark-server-" + version + "-linux-" + arch + ".tar.gz",
        size: 1,
        sha256: "b".repeat(64),
      },
    ]),
  ),
}).padEnd(4096);
const files: Record<string, string> = {
  "Whaleshark.exe": "app",
  "resources/app.asar": "archive",
  "resources/whaleshark-askpass.exe": "helper",
  "resources/server-release.json": list,
  "resources/release-key.pub": key,
};
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
let root: string;
let app: string;
let inventory: string;
const check = () => verifyInventorySync(app, version, key);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "inventory-"));
  app = join(root, version);
  inventory = join(app, inventoryName);
  mkdirSync(join(app, "resources"), { recursive: true });
  for (const [name, data] of Object.entries(files)) writeFileSync(join(app, name), data);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("the installed copy alone permits installer and updater files alongside its verified payload", async () => {
  await writeInventory(app, version);
  const text = readFileSync(inventory, "utf8");
  expect(JSON.parse(text)).toEqual({
    version,
    files: Object.keys(files)
      .sort()
      .map((name) => ({
        name,
        size: Buffer.byteLength(files[name]),
        sha256: sha(files[name]),
      })),
  });
  expect(check()).toBe(sha(text));
  expect(await verifyInventory(app, version, key, undefined, sha(list))).toBe(sha(text));
  await expect(verifyInventory(app, version, key, undefined, sha(list.trim()))).rejects.toThrow();
  await expect(writeInventory(app, version)).rejects.toThrow();
  writeFileSync(join(app, "Uninstall Whaleshark.exe"), "other");
  expect(() => checkInventory(app, version, key, true)).not.toThrow();
  expect(check).toThrow();
  expect(() => removePayload(app, sha(text))).toThrow();
  expect(readFileSync(join(app, "Uninstall Whaleshark.exe"), "utf8")).toBe("other");
});

test("a rehearsal without the owner's key still verifies every packaged file", async () => {
  rmSync(join(app, "resources/release-key.pub"));
  rmSync(join(app, "resources/server-release.json"));
  const build = version + "+dev";
  await writeInventory(app, build);
  expect(await verifyInventory(app, build)).toBe(sha(readFileSync(inventory, "utf8")));
  await expect(verifyInventory(app, build, key)).rejects.toThrow();
  await expect(verifyInventory(app, version)).rejects.toThrow();
});

test("a package holds only the key of its own version's kind", async () => {
  const nightly = "1.0.1-nightly.20261222.1";
  await expect(writeInventory(app, nightly)).rejects.toThrow("Invalid payload file");
  const nightlyKey = testSignature(Buffer.alloc(0), "nightly").keyText;
  writeFileSync(join(app, "resources/nightly-key.pub"), nightlyKey);
  await expect(writeInventory(app, version)).rejects.toThrow("Invalid payload file");
  rmSync(join(app, "resources/release-key.pub"));
  await writeInventory(app, nightly);
  await verifyPackage(app, nightly);
});

test("the digest pins cleanup to a complete, unchanged payload", async () => {
  await writeInventory(app, version);
  const digest = check();
  expect(() => removePayload(app, sha(""))).toThrow();
  for (const [name, data] of Object.entries(files)) {
    const path = join(app, name);
    writeFileSync(path, "A".repeat(data.length));
    expect(check).toThrow();
    expect(() => removePayload(app, digest)).toThrow();
    rmSync(path);
    expect(check).toThrow();
    writeFileSync(path, data);
  }
  removePayload(app, digest);
  expect(existsSync(app)).toBe(false);
});

test("a valid file inventory cannot substitute a different release list or public key", async () => {
  const another = testSignature(Buffer.alloc(0)).keyText;
  for (const [name, text] of [
    ["resources/release-key.pub", another],
    ["resources/release-key.pub", key.padEnd(1025)],
    ["resources/server-release.json", list + " "],
    ["resources/server-release.json", list.replaceAll(version, "111.111.111")],
    ["resources/server-release.json", "{}"],
  ]) {
    writeFileSync(join(app, name), text);
    await writeInventory(app, version);
    expect(check).toThrow();
    rmSync(inventory);
    writeFileSync(join(app, name), files[name]);
  }
});

test("only the canonical inventory of the extracted files is accepted", async () => {
  await writeInventory(app, version);
  const text = readFileSync(inventory, "utf8");
  for (const bad of [
    "{",
    "[]",
    text + " ",
    text.padEnd(256 * 1024 + 1),
    text.replace("Whaleshark.exe", "../outside"),
    text.replace("Whaleshark.exe", "resources/app.asar"),
    text.replace("Whaleshark.exe", "WHALESHARK.exe"),
    text.replace('"size":3', '"size":4'),
    text.replace(sha("app"), "x".repeat(64)),
    text.replace(sha("app"), sha("other")),
    text.replace(version, "1.2.3"),
  ]) {
    writeFileSync(inventory, bad);
    expect(check).toThrow();
  }
});

type Written = { files: { name: string; size: number; sha256: string }[] };

async function writeLater(change: (inventory: Written) => object = (value) => value) {
  const later = { "resources/notices.json": "new", "resources/models/a.bin": "b", "tool.exe": "c" };
  await writeInventory(app, version);
  const value = JSON.parse(readFileSync(inventory, "utf8")) as Written;
  mkdirSync(join(app, "resources/models"));
  for (const [name, data] of Object.entries(later)) {
    writeFileSync(join(app, name), data);
    value.files.push({ name, size: data.length, sha256: sha(data) });
  }
  value.files.sort((a, b) => (a.name < b.name ? -1 : 1));
  writeFileSync(inventory, JSON.stringify(change(value)));
}

test("a later release may add files and fields, which packaging this version refuses", async () => {
  await writeInventory(app, version);
  await verifyPackage(app, version);
  const text = readFileSync(inventory, "utf8");
  for (const added of [
    { ...JSON.parse(text), format: 2 },
    {
      version,
      files: (JSON.parse(text) as Written).files.map((file) => ({ ...file, mode: "x" })),
    },
  ]) {
    writeFileSync(inventory, JSON.stringify(added));
    expect(check()).toBe(sha(JSON.stringify(added)));
    await expect(verifyPackage(app, version)).rejects.toThrow("Unexpected packaged file");
  }
  rmSync(inventory);
  await writeLater();
  const digest = check();
  await expect(verifyPackage(app, version)).rejects.toThrow("Unexpected packaged file");
  removePayload(app, digest);
  expect(existsSync(app)).toBe(false);
});

test("files that a later release adds are still checked", async () => {
  await writeLater();
  const path = join(app, "resources/notices.json");
  for (const damage of [() => writeFileSync(path, "bad"), () => rmSync(path)]) {
    damage();
    expect(check).toThrow();
    writeFileSync(path, "new");
    expect(check).not.toThrow();
  }
  writeFileSync(join(app, "resources/unlisted"), "x");
  expect(check).toThrow();
});

test.each(["../outside", "resources/a:b", "resources/CON", "resources/APP.ASAR", "/z"])(
  "the unknown name %s is refused",
  async (name) => {
    await writeLater((value) => {
      value.files.find((file) => file.name === "resources/notices.json")!.name = name;
      value.files.sort((a, b) => (a.name < b.name ? -1 : 1));
      return value;
    });
    expect(check).toThrow("Invalid inventory entry");
  },
);

test("partial cleanup removes files that a later release added", async () => {
  await writeLater();
  rmSync(join(app, "resources/app.asar"));
  removePartial(app, version);
  expect(existsSync(app)).toBe(false);
});

test("a later release's server list may hold more platforms", async () => {
  const value = JSON.parse(list) as { files: object };
  const later = { ...value, files: { ...value.files, "darwin-arm64": {} } };
  writeFileSync(join(app, "resources/server-release.json"), JSON.stringify(later));
  await writeInventory(app, version);
  expect(check).not.toThrow();
});

test("staging and cleanup refuse links, even to identical bytes", async () => {
  await expect(verifyInventory(app, version)).rejects.toThrow(
    /^Could not read the payload inventory$/,
  );
  const alias = join(root, "alias");
  symlinkSync(app, alias);
  await expect(verifyInventory(alias, version)).rejects.toThrow(/^Invalid inventory root$/);
  await writeInventory(app, version);
  const digest = check();
  for (const name of ["resources", inventoryName, "resources/app.asar"]) {
    const path = join(app, name);
    const outside = join(root, "outside");
    renameSync(path, outside);
    symlinkSync(outside, path);
    expect(check).toThrow();
    expect(() => removePayload(app, digest)).toThrow();
    rmSync(path);
    renameSync(outside, path);
  }
  linkSync(join(app, "Whaleshark.exe"), join(root, "other"));
  expect(check).toThrow();
  expect(() => removePayload(app, digest)).toThrow();
  expect(readFileSync(join(root, "other"), "utf8")).toBe("app");
});

test("rejects aliases, a second helper, server files and unknown resources at packaging", async () => {
  for (const name of [
    "server/node",
    "CON .txt",
    "lpt1  .log",
    "Aux .txt/file",
    "extra.exe",
    "CON.txt",
    "a.",
    "name ",
    "foo:bar",
    "a\\b",
    "SHORT~1",
    "resources/extra",
    "WHALESHARK-INVENTORY.JSON",
  ]) {
    const path = join(app, name);
    const directory = name.includes("/") && name !== "resources/extra" ? dirname(path) : undefined;
    if (directory) mkdirSync(directory);
    writeFileSync(path, "x");
    await expect(writeInventory(app, version)).rejects.toThrow();
    rmSync(directory ?? path, {
      recursive: true,
    });
  }
  writeFileSync(join(app, "A"), "one");
  writeFileSync(join(app, "a"), "two");
  await expect(writeInventory(app, version)).rejects.toThrow();
});

test("the server for Windows is packaged whole, with its own programs and package folders", async () => {
  const server = join(app, "resources/server");
  mkdirSync(join(server, "node_modules/@scope/part-win32-x64"), { recursive: true });
  writeFileSync(join(server, "node.exe"), "node");
  writeFileSync(join(server, "node_modules/@scope/part-win32-x64/part.dll"), "part");
  await writeInventory(app, version);
  await verifyInventory(app, version);
  writeFileSync(join(server, "node.exe"), "edon");
  await expect(verifyInventory(app, version)).rejects.toThrow();
});

test("the 512-byte name and total unpacked limit include their last byte", async () => {
  const prefix = "a".repeat(254) + "/" + "b".repeat(254);
  mkdirSync(join(app, prefix), { recursive: true });
  const path = join(app, prefix, "ab");
  writeFileSync(path, "x");
  await writeInventory(app, version);
  const total =
    Object.values(files).reduce((bytes, text) => bytes + Buffer.byteLength(text), 1) +
    readFileSync(inventory).length;
  rmSync(inventory);
  await expect(writeInventory(app, version, total - 1)).rejects.toThrow();
  await expect(writeInventory(app, version, 1)).rejects.toThrow();
  await writeInventory(app, version, total);
  expect(check).not.toThrow();
  rmSync(inventory);
  renameSync(path, path + "c");
  await expect(writeInventory(app, version)).rejects.toThrow();
});

test("streaming checks notice cancellation, a switched target and changes to earlier files", async () => {
  await writeInventory(app, version);
  const stop = new AbortController();
  const checking = verifyInventory(app, version, key, stop.signal);
  stop.abort();
  await expect(checking).rejects.toThrow();
  const switched = verifyInventory(app, version, key);
  const path = join(app, "Whaleshark.exe");
  renameSync(path, join(root, "moved"));
  writeFileSync(path, "app");
  await expect(switched).rejects.toThrow();
  const changed = verifyInventory(app, version, key);
  writeFileSync(path, "bad");
  await expect(changed).rejects.toThrow();
});

test("partial extraction cleanup requires a valid matching inventory", async () => {
  expect(() => removePartial(app, version)).toThrow();
  await writeInventory(app, version);
  rmSync(join(app, "resources/app.asar"));
  expect(() => removePartial(app, "1.2.3")).toThrow();
  const text = readFileSync(inventory, "utf8");
  writeFileSync(inventory, text.replace("resources/app.asar", "../outside"));
  expect(() => removePartial(app, version)).toThrow();
  expect(existsSync(join(app, "Whaleshark.exe"))).toBe(true);
  writeFileSync(inventory, text);
  removePartial(app, version);
  expect(existsSync(app)).toBe(false);
});

test("partial cleanup preserves unrelated, changed, truncated and linked files", async () => {
  await writeInventory(app, version);
  const outside = join(root, "outside");
  writeFileSync(outside, "helper");
  const helper = join(app, "resources/whaleshark-askpass.exe");
  rmSync(helper);
  symlinkSync(outside, helper);
  writeFileSync(join(app, "resources/app.asar"), "changed");
  writeFileSync(join(app, "resources/server-release.json"), "cut");
  writeFileSync(join(app, "other"), "safe");
  expect(() => removePartial(app, version)).toThrow();
  expect(existsSync(join(app, "Whaleshark.exe"))).toBe(false);
  expect(readFileSync(join(app, "resources/app.asar"), "utf8")).toBe("changed");
  expect(readFileSync(join(app, "resources/server-release.json"), "utf8")).toBe("cut");
  expect(readFileSync(helper, "utf8")).toBe("helper");
  expect(readFileSync(join(app, "other"), "utf8")).toBe("safe");
});

test("exactly 256 KiB of inventory fits and one more byte fails packaging", async () => {
  await writeInventory(app, version);
  let remaining = 256 * 1024 - readFileSync(inventory).length;
  rmSync(inventory);
  const prefix = "z".repeat(250) + "/" + "y".repeat(149) + "/";
  mkdirSync(join(app, prefix), { recursive: true });
  const overhead = 1 + JSON.stringify({ name: prefix, size: 1, sha256: sha("x") }).length;
  const count = Math.ceil(remaining / (overhead + 110));
  let last = "";
  for (let i = 0; i < count; i++) {
    const length = Math.floor(remaining / (count - i)) - overhead;
    last = join(app, prefix + i.toString().padStart(length, "0"));
    writeFileSync(last, "x");
    remaining -= overhead + length;
  }
  await writeInventory(app, version);
  expect(readFileSync(inventory).length).toBe(256 * 1024);
  expect(check).not.toThrow();
  rmSync(inventory);
  renameSync(last, last + "z");
  await expect(writeInventory(app, version)).rejects.toThrow();
});

test("the parser counts the inventory itself against 1 GiB before reading payload files", async () => {
  await writeInventory(app, version);
  const value = JSON.parse(readFileSync(inventory, "utf8")) as { files: Array<{ size: number }> };
  const [first, ...rest] = value.files;
  first.size = 1024 ** 3;
  first.size -=
    Buffer.byteLength(JSON.stringify(value)) + rest.reduce((sum, item) => sum + item.size, 0);
  writeFileSync(inventory, JSON.stringify(value));
  expect(check).toThrow("Invalid payload file type, link count or size");
  first.size++;
  writeFileSync(inventory, JSON.stringify(value));
  expect(check).toThrow("Inventory exceeds payload limit");
});

test("the parser checks relative names before looking up their files", async () => {
  await writeInventory(app, version);
  const value = JSON.parse(readFileSync(inventory, "utf8")) as {
    files: Array<{ name: string; size: number; sha256: string }>;
  };
  const entry = { name: "z/".repeat(255) + "zz", size: 1, sha256: sha("x") };
  value.files.push(entry);
  writeFileSync(inventory, JSON.stringify(value));
  expect(check).toThrow("Incomplete inventory contents");
  entry.name += "z";
  writeFileSync(inventory, JSON.stringify(value));
  expect(check).toThrow("Invalid inventory entry");
});

test("inventory paths count 32767 UTF-16 units including separators", () => {
  const folder = "/" + "🦈".repeat(16381);
  expect(inventoryPath(folder, "abc")).toHaveLength(32767);
  expect(() => inventoryPath(folder, "abcd")).toThrow("Inventory path too long");
});
