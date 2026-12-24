import { describe, expect, test } from "vite-plus/test";
import { checkDraft, messages, nameProblem, type EntryDraft } from "./fields";

const draft = (change: Partial<EntryDraft> = {}): EntryDraft => ({
  host: "forge.example",
  user: "",
  port: "",
  identityFile: "",
  connectAtStart: true,
  ...change,
});

const check = (change: Partial<EntryDraft>, others = 0) => checkDraft(draft(change), others);

describe("a display name", () => {
  test("is at most 64 characters, and may be empty", () => {
    expect(nameProblem("")).toBeUndefined();
    expect(nameProblem("x".repeat(64))).toBeUndefined();
    expect(nameProblem("x".repeat(65))).toBe(messages.nameLong);
    expect(nameProblem("😀".repeat(64))).toBeUndefined();
    expect(nameProblem("😀".repeat(65))).toBe(messages.nameLong);
  });

  test("has no control characters", () => {
    expect(nameProblem("a\u0007b")).toBe(messages.nameControl);
    expect(nameProblem("a\tb")).toBe(messages.nameControl);
  });
});

describe("the host", () => {
  test.each([
    "forge",
    "forge.example.com",
    "build_box-1",
    "192.168.0.7",
    "fe80::1%eth0",
    "forge:22",
    "[::1]",
    "[2001:db8::1]",
    "[fe80::1%eth0]",
    "[::ffff:192.0.2.1]",
    "[1:2:3:4:5:6:7:8]",
    "[1:2:3:4:5:6:1.2.3.4]",
  ])("accepts %s", (host) => {
    expect(check({ host }).errors).toEqual({});
  });

  test.each([
    "for ge",
    "forge/22",
    "forge;ls",
    "forgé",
    "[forge]",
    "[1:2:3:4:5:6:7:8:9]",
    "[1::2::3]",
    "[::1",
    "::1]",
    "[1:2:3:4:5:6:7]",
    "[12345::1]",
    "[::1%]",
    "[:::]",
    "[1.2.3.4]",
    "[::1.2.3]",
    "[::1.2.3.256]",
    "[]",
  ])("refuses %s", (host) => {
    expect(check({ host }).errors).toEqual({ host: messages.host });
  });

  test("is not empty, and does not start with a dash", () => {
    expect(check({ host: "" }).errors).toEqual({ host: messages.hostEmpty });
    expect(check({ host: "-oProxyCommand=x" }).errors).toEqual({ host: messages.hostDash });
    expect(check({ host: "a-b" }).errors).toEqual({});
  });

  test("is at most 253 bytes", () => {
    expect(check({ host: "a".repeat(253) }).errors).toEqual({});
    expect(check({ host: "a".repeat(254) }).errors).toEqual({ host: messages.host });
    const bracketed = `[${"1:".repeat(3)}1::]`;
    expect(check({ host: bracketed }).errors).toEqual({});
  });
});

describe("the user", () => {
  test("is optional, and 1 to 32 safe characters", () => {
    expect(check({ user: "" }).errors).toEqual({});
    expect(check({ user: "ada.l_o-1" }).errors).toEqual({});
    expect(check({ user: "a".repeat(32) }).errors).toEqual({});
    expect(check({ user: "a".repeat(33) }).errors).toEqual({ user: messages.user });
    expect(check({ user: "-ada" }).errors).toEqual({ user: messages.user });
    expect(check({ user: "ada lovelace" }).errors).toEqual({ user: messages.user });
    expect(check({ user: "ada@host" }).errors).toEqual({ user: messages.user });
  });
});

describe("a user before the host", () => {
  test("is taken as the user", () => {
    expect(check({ host: " ada@forge.example " }).entry).toMatchObject({
      host: "forge.example",
      user: "ada",
    });
    expect(check({ host: "ada@[::1]" }).entry).toMatchObject({ host: "[::1]", user: "ada" });
    expect(check({ host: "ada@forge", user: "ada" }).entry).toMatchObject({ user: "ada" });
  });

  test("is refused when the User field says another one", () => {
    const { errors, entry } = check({ host: "ada@forge", user: "bob" });
    expect(errors).toEqual({
      host: "The host names the user ada, but the User field says bob.",
    });
    expect(entry).toBeUndefined();
  });

  test.each(["@forge", "a b@forge", "ada@for ge"])("refuses %s", (host) => {
    expect(check({ host }).errors).toEqual({ host: messages.host });
  });

  test("still needs a host, and no dash first", () => {
    expect(check({ host: "ada@" }).errors).toEqual({ host: messages.hostEmpty });
    expect(check({ host: "-ada@forge" }).errors).toEqual({ host: messages.hostDash });
    expect(check({ host: "ada@-x" }).errors).toEqual({ host: messages.hostDash });
  });
});

describe("the port", () => {
  test("is optional, and a whole number from 1 to 65535", () => {
    expect(check({ port: "" }).errors).toEqual({});
    expect(check({ port: "1" }).errors).toEqual({});
    expect(check({ port: "65535" }).errors).toEqual({});
    for (const port of ["0", "65536", "-1", "22.5", "2e3", "0x16", "22a", "port"]) {
      expect(check({ port }).errors).toEqual({ port: messages.port });
    }
  });

  test("is a number in the entry", () => {
    expect(check({ port: " 2222 " }).entry?.port).toBe(2222);
  });
});

describe("the identity file", () => {
  test("is optional, absolute or starting with ~/, and at most 1,024 bytes", () => {
    expect(check({ identityFile: "" }).errors).toEqual({});
    expect(check({ identityFile: "/home/ada/.ssh/id" }).errors).toEqual({});
    expect(check({ identityFile: "~/.ssh/id" }).errors).toEqual({});
    expect(check({ identityFile: "id_ed25519" }).errors).toEqual({
      identityFile: messages.identityFile,
    });
    expect(check({ identityFile: "~id" }).errors).toEqual({ identityFile: messages.identityFile });
    expect(check({ identityFile: "/a\u0000b" }).errors).toEqual({
      identityFile: messages.identityFile,
    });
    const long = (length: number) => `/${"a".repeat(length - 1)}`;
    expect(check({ identityFile: long(1024) }).errors).toEqual({});
    expect(check({ identityFile: long(1025) }).errors).toEqual({
      identityFile: messages.identityFile,
    });
    expect(check({ identityFile: `/${"é".repeat(512)}` }).errors).toEqual({
      identityFile: messages.identityFile,
    });
  });
});

describe("the entry", () => {
  test("holds only the fields that are set, trimmed", () => {
    expect(check({}).entry).toEqual({
      host: "forge.example",
      connectAtStart: true,
    });
    expect(
      checkDraft(
        draft({
          host: " forge ",
          user: " ada ",
          port: " 22 ",
          identityFile: " ~/.ssh/id ",
          connectAtStart: false,
        }),
        0,
        "0123456789ab",
      ).entry,
    ).toEqual({
      id: "0123456789ab",
      host: "forge",
      user: "ada",
      port: 22,
      identityFile: "~/.ssh/id",
      connectAtStart: false,
    });
  });

  test("is missing while any field is wrong", () => {
    expect(check({ host: "-x" }).entry).toBeUndefined();
    expect(check({ port: "0" }).entry).toBeUndefined();
  });

  test("is refused when 32 others are saved, and not when 31 are", () => {
    expect(check({}, 31)).toMatchObject({ entry: { host: "forge.example" } });
    const full = check({}, 32);
    expect(full.entry).toBeUndefined();
    expect(full.formError).toBe(messages.tooMany);
    expect(full.errors).toEqual({});
  });
});

test("Windows drive and home identities use the saved byte limit", () => {
  const identity = (identityFile: string) =>
    checkDraft(draft({ identityFile }), 0, undefined, false);
  for (const value of ["C:/id", "c:\\my key", "~\\file", "~/file", "D:/" + "é".repeat(510) + "x"])
    expect(identity(value).entry?.identityFile).toBe(value);
  expect(identity("").entry?.identityFile).toBeUndefined();
  for (const value of [
    "C:id",
    "/key",
    "\\key",
    "\\\\?\\C:\\file",
    "//host/id",
    "\\\\.\\file",
    "C:/a\t",
    "C:/" + "é".repeat(511),
  ])
    expect(identity(value).errors.identityFile).toBe(messages.windowsIdentity);
});

test.each([
  "C:\\NUL",
  "C:/keys/COM1.key",
  "~\\CON",
  "D:/aux.txt",
  "~/lpt².bin",
  "c:/PRN /id",
  "~/com³",
  "C:/keys/conout$.txt",
])("Windows refuses the device %s as an identity", (identityFile) => {
  expect(checkDraft(draft({ identityFile }), 0, undefined, false).errors.identityFile).toBe(
    messages.windowsIdentity,
  );
});
