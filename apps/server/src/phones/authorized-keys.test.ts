import {
  appendFileSync,
  chmodSync,
  closeSync,
  existsSync,
  linkSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { getgid, getuid } from "node:process";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { temporaryFolder } from "../test-support.ts";
import { AuthorizedKeys, KeysFileError, maxKeysFileBytes } from "./authorized-keys.ts";
import cases from "./authorized-keys-cases.json" with { type: "json" };
import {
  encodedKey,
  computerLineText,
  instanceOf,
  pairLineText,
  parseOwnLine,
  phoneLineText,
} from "./key-lines.ts";

const instance = instanceOf("/data");
const { phone } = cases;
const withPhone = (text: string) => text.replaceAll("PHONE", () => phone.line);
const pair = (id: string, owner = instance) =>
  pairLineText({
    id: id.repeat(32),
    instance: owner,
    publicKey: Buffer.alloc(32, 9),
    command: `sh -c 'exec /n /m pair ${id.repeat(32)}'`,
    expires: "20300101000000Z",
  });

let home: string;
let folder: string;
let path: string;
let remove: () => Promise<void>;

beforeEach(async () => {
  ({ path: home, remove } = await temporaryFolder());
  folder = join(home, ".ssh");
  path = join(folder, "authorized_keys");
});

afterEach(async () => {
  if (existsSync(folder)) chmodSync(folder, 0o700);
  await remove();
});

function keys(step?: (step: "before" | "after") => void) {
  return new AuthorizedKeys({ home, uid: getuid!(), instance, step });
}

function place(text: string | null, mode = 0o600): void {
  mkdirSync(folder, { mode: 0o700, recursive: true });
  if (text === null) return;
  writeFileSync(path, Buffer.from(text, "latin1"));
  chmodSync(path, mode);
}

const text = () => readFileSync(path, "latin1");
const mode = (of: string) => statSync(of).mode & 0o7777;
const isPhone = { remove: ({ kind }: { kind: string }) => kind === "phone" };

test("the phone's line is the one in the shared cases", () => {
  expect(phoneLineText(phone.id, Buffer.from(phone.publicKey, "base64"))).toBe(phone.line);
  expect(parseOwnLine(phone.line, "any")).toEqual({
    kind: "phone",
    id: phone.id,
    key: encodedKey(Buffer.alloc(32, 1)),
  });
});

test.each(cases.added)("adds a line and takes it away again: $name", ({ before, after }) => {
  if (before !== null) place(before);
  keys().change({ add: phone.line });
  expect(text()).toBe(withPhone(after));
  keys().change(isPhone);
  expect(text()).toBe(before ?? "");
  expect(readdirSync(folder)).toEqual(["authorized_keys"]);
});

test.each(cases.notOurs)("never removes a line that is not exactly Whaleshark's: %s", (line) => {
  const other = `${withPhone(line)}\n`;
  place(other);
  keys().change({ remove: () => true });
  expect(text()).toBe(other);
  expect(keys().read().own).toEqual([]);
});

test("removes a one-time key of this server and leaves another server's", () => {
  place(`${pair("a")}\n${pair("b", "f".repeat(12))}\n${phone.line}\n`);
  expect(
    keys()
      .read()
      .own.map(({ kind, id }) => [kind, id]),
  ).toEqual([
    ["pair", "a".repeat(32)],
    ["phone", phone.id],
  ]);
  keys().change({ remove: ({ kind }) => kind === "pair" });
  expect(text()).toBe(`${pair("b", "f".repeat(12))}\n${phone.line}\n`);
});

test("tells whether a key is also on a line of the person's own", () => {
  const key = encodedKey(Buffer.alloc(32, 1));
  place(`# ${key}\n${phone.line}\n`);
  expect(keys().read().hasElsewhere(key)).toBe(false);
  appendFileSync(path, `ssh-ed25519 ${key} me\n`);
  expect(keys().read().hasElsewhere(key)).toBe(true);
});

test("makes the folder and the file with the permissions SSH needs", () => {
  const before = process.umask(0);
  try {
    keys().change({ add: phone.line });
  } finally {
    process.umask(before);
  }
  expect([mode(folder), mode(path)]).toEqual([0o700, 0o600]);
});

test("keeps the permissions, except that others may not write", () => {
  place("a\n", 0o644);
  keys().change({ add: phone.line });
  expect(mode(path)).toBe(0o644);
  chmodSync(path, 0o666);
  chmodSync(folder, 0o775);
  keys().change({ add: pair("a") });
  expect([mode(folder), mode(path)]).toEqual([0o755, 0o644]);
  expect(statSync(path).gid).toBe(getgid!());
});

test("does not write or make anything when there is nothing to remove", () => {
  keys().change({ remove: () => true });
  expect(readdirSync(home)).toEqual([]);
  place("a\n");
  const { ino, mtimeMs } = statSync(path);
  keys().change({ remove: () => true });
  expect(statSync(path)).toMatchObject({ ino, mtimeMs });
});

const refused: [string, RegExp, () => void][] = [
  [
    "the file is a link",
    /authorized_keys is a link to another file/,
    () => {
      place(null);
      writeFileSync(join(home, "real"), "a\n", { mode: 0o600 });
      symlinkSync(join(home, "real"), path);
    },
  ],
  [
    "the file is a hard link",
    /is a link to another file/,
    () => {
      place("a\n");
      linkSync(path, join(home, "real"));
    },
  ],
  [
    "the folder is a link",
    /\.ssh is a link to another folder/,
    () => {
      mkdirSync(join(home, "real"));
      symlinkSync(join(home, "real"), folder);
    },
  ],
  ["the folder is a file", /\.ssh is not a folder/, () => writeFileSync(folder, "")],
  ["the file is a folder", /is not a file/, () => mkdirSync(path, { recursive: true })],
  ["the file is read-only", /is read-only/, () => place("a\n", 0o400)],
  [
    "the folder is read-only",
    /\.ssh is read-only/,
    () => {
      place("a\n");
      chmodSync(folder, 0o500);
    },
  ],
  ["the file cannot be read", /cannot read/, () => place("a\n", 0o200)],
  ["the file is very large", /too large/, () => place("a".repeat(maxKeysFileBytes + 1))],
];

test.each(refused)("changes nothing when %s", (_name, message, prepare) => {
  prepare();
  const state = () => {
    const stats = statSync(folder);
    return [stats.ino, stats.mode, stats.isDirectory() ? readdirSync(folder) : []];
  };
  const before = state();
  expect(() => keys().change({ add: phone.line })).toThrow(KeysFileError);
  expect(() => keys().change({ add: phone.line })).toThrow(message);
  expect(state()).toEqual(before);
  try {
    expect(readFileSync(join(home, "real"), "utf8")).toBe("a\n");
  } catch (error) {
    expect(["ENOENT", "EISDIR"]).toContain((error as NodeJS.ErrnoException).code);
  }
});

test("changes nothing when the file or the folder belongs to another user", () => {
  place("a\n");
  const other = new AuthorizedKeys({ home, uid: getuid!() + 1, instance });
  expect(() => other.change({ add: phone.line })).toThrow(/\.ssh belongs to another user/);
  expect(() => other.read()).toThrow(/authorized_keys belongs to another user/);
  expect(text()).toBe("a\n");
});

test("a change that lands before the write is kept, however it was made", () => {
  const edits = [
    () => appendFileSync(path, "appended\n"),
    () => {
      writeFileSync(`${path}.new`, `replaced\n${text()}`, { mode: 0o600 });
      renameSync(`${path}.new`, path);
    },
    () => writeFileSync(path, "rewritten\n"),
    () => chmodSync(path, 0o640),
  ];
  place("a\n");
  keys((step) => {
    if (step === "before") edits.shift()?.();
  }).change({ add: phone.line });
  expect(text()).toBe(`rewritten\n${phone.line}\n`);
  expect(mode(path)).toBe(0o640);
  expect(readdirSync(folder)).toEqual(["authorized_keys"]);
});

test("a program that had the file open and writes after the change loses nothing", () => {
  place("a\n");
  const fd = openSync(path, "a");
  let written = false;
  keys((step) => {
    if (step === "after" && !written) {
      written = true;
      writeSync(fd, "late\n");
    }
  }).change({ add: phone.line });
  closeSync(fd);
  expect(text()).toBe(`a\nlate\n${phone.line}\n`);
});

test("a file that appears while a new one is made is not replaced", () => {
  let made = false;
  keys((step) => {
    if (step === "before" && !made) {
      made = true;
      writeFileSync(path, "theirs\n", { mode: 0o600 });
    }
  }).change({ add: phone.line });
  expect(text()).toBe(`theirs\n${phone.line}\n`);
});

test("a file that is removed meanwhile is made new", () => {
  place("a\n");
  let removed = false;
  keys((step) => {
    if (step === "before" && !removed) {
      removed = true;
      rmSync(path);
    }
  }).change({ add: phone.line });
  expect(text()).toBe(`${phone.line}\n`);
});

test("gives up on a file that never stops changing", () => {
  place("a\n");
  let count = 0;
  const change = () =>
    keys((step) => {
      if (step === "before") appendFileSync(path, `${count++}\n`);
    }).change({ add: phone.line });
  expect(change).toThrow(/keeps changing/);
  expect(text()).not.toContain("whaleshark");
  expect(readdirSync(folder)).toEqual(["authorized_keys"]);
});

test("a partial file of a server that ended is removed, and nothing else", () => {
  place("a\n");
  const ours = join(folder, `.authorized_keys.whaleshark-${instance}-00ff`);
  const theirs = join(folder, ".authorized_keys.whaleshark-ffffffffffff-00ff");
  for (const partial of [ours, theirs]) writeFileSync(partial, "half");
  keys().removePartials();
  expect(readdirSync(folder).sort()).toEqual([
    ".authorized_keys.whaleshark-ffffffffffff-00ff",
    "authorized_keys",
  ]);
});

test("the line of a computer on the hub belongs to the server that wrote it, and only unchanged", () => {
  const id = "b".repeat(32);
  const command = `sh -c 'exec /n /m hub-take ${id}'`;
  const line = computerLineText({
    kind: "hub",
    id,
    instance,
    publicKey: Buffer.alloc(32, 7),
    command,
  });
  const key = encodedKey(Buffer.alloc(32, 7));
  expect(line).toBe(
    `restrict,command="${command}" ssh-ed25519 ${key} whaleshark-hub-${instance}-${id}`,
  );
  expect(parseOwnLine(line, instance)).toEqual({ kind: "hub", id, key, command });
  for (const other of [
    ` ${line}`,
    `${line} `,
    `# ${line}`,
    line.replace("restrict,", ""),
    line.replace("restrict,", "restrict,pty,"),
    line.replace(`hub-take ${id}`, `hub-take ${"c".repeat(32)}`),
  ])
    expect(parseOwnLine(other, instance)).toBeUndefined();
  expect(parseOwnLine(line, instanceOf("/other"))).toBeUndefined();

  place(`# mine\n${line}\n${pair("a")}\n${phone.line}\n`);
  keys().change({ remove: ({ kind }) => kind === "hub" });
  expect(text()).toBe(`# mine\n${pair("a")}\n${phone.line}\n`);
});

test("a line is never built from a key of another size", () => {
  for (const length of [0, 31, 33, 64])
    expect(() => phoneLineText(phone.id, Buffer.alloc(length))).toThrow(RangeError);
  expect(() =>
    pairLineText({
      id: phone.id,
      instance,
      publicKey: Buffer.alloc(32),
      command: `x" ssh-rsa pair ${phone.id}`,
      expires: "20300101000000Z",
    }),
  ).toThrow(/not valid/);
});
