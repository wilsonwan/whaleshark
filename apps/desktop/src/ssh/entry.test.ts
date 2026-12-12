import { describe, expect, test } from "vite-plus/test";
import {
  checkEntry,
  endpointOf,
  maxEntries,
  messages,
  newMachineId,
  sameRoute,
  type MachineEntry,
} from "./entry";

const valid = { name: "Build box", host: "build.example.test", connectAtStart: true };

function fails(input: unknown, others: MachineEntry[] = []) {
  const result = checkEntry(input, others);
  if (result.ok) throw new Error(`Expected a refusal for ${JSON.stringify(input)}`);
  return result;
}

const other = (name: string, id = "aaaaaaaaaaaa"): MachineEntry => ({
  id,
  name,
  host: "h",
  connectAtStart: true,
});

describe("checking an entry", () => {
  test("accepts the smallest entry, makes its id and keeps only the fields it knows", () => {
    const result = checkEntry({ ...valid, extra: 1 }, [], () => "0123456789ab");
    expect(result).toEqual({ ok: true, entry: { id: "0123456789ab", ...valid } });
  });

  test("keeps every optional field, and an id that is given", () => {
    const input = {
      id: "0123456789ab",
      ...valid,
      user: "alice",
      port: 2222,
      identityFile: "~/.ssh/key",
    };
    expect(checkEntry(input, [])).toEqual({ ok: true, entry: input });
  });

  test("an empty user, port or identity file is as if not set", () => {
    const result = checkEntry({ ...valid, user: "", identityFile: "" }, [], () => "0123456789ab");
    expect(result).toEqual({ ok: true, entry: { id: "0123456789ab", ...valid } });
  });

  test("ids are 12 lowercase hex characters", () => {
    expect(newMachineId()).toMatch(/^[0-9a-f]{12}$/);
    for (const id of ["ABCDEF012345", "0123456789a", "0123456789abc", 7, null]) {
      expect(fails({ ...valid, id })).toMatchObject({ ok: false });
    }
  });

  test("a name is 1 to 64 characters of code points, with no control character", () => {
    expect(fails({ ...valid, name: "" })).toEqual({
      ok: false,
      field: "name",
      message: messages.nameEmpty,
    });
    expect(fails({ ...valid, name: 3 })).toMatchObject({ field: "name", message: "Enter a name." });
    expect(checkEntry({ ...valid, name: "a".repeat(64) }, []).ok).toBe(true);
    expect(checkEntry({ ...valid, name: "𝔸".repeat(64) }, []).ok).toBe(true);
    expect(fails({ ...valid, name: "a".repeat(65) })).toMatchObject({
      field: "name",
      message: "Use at most 64 characters.",
    });
    expect(fails({ ...valid, name: "𝔸".repeat(65) })).toMatchObject({ field: "name" });
    for (const name of ["a\nb", "a\u0000", "\u007f", "a\u0085b"]) {
      expect(fails({ ...valid, name })).toMatchObject({
        field: "name",
        message: "Use no control characters.",
      });
    }
  });

  test("a name is unique among the others ignoring case", () => {
    expect(fails({ ...valid, name: "BUILD BOX" }, [other("build box")])).toEqual({
      ok: false,
      field: "name",
      message: "Another connection has this name.",
    });
    expect(checkEntry({ ...valid, name: "Build box" }, [other("Other")]).ok).toBe(true);
  });

  test("a host is 1 to 253 bytes of the allowed characters, or an IPv6 address in brackets", () => {
    expect(fails({ ...valid, host: "" })).toMatchObject({
      field: "host",
      message: "Enter a host.",
    });
    expect(fails({ ...valid, host: undefined })).toMatchObject({ message: "Enter a host." });
    expect(fails({ ...valid, host: "-oProxyCommand=x" })).toMatchObject({
      field: "host",
      message: "A host cannot start with -.",
    });
    const generic =
      "Use a host name, an address, an alias from your SSH configuration, or an IPv6 address in [ ].";
    for (const host of [
      "a b",
      "a/b",
      "a;b",
      "a\nb",
      "ünï",
      "[::1",
      "::1]",
      "[not-an-address]",
      "[]",
      "[1.2.3.4]",
    ]) {
      expect(fails({ ...valid, host })).toEqual({ ok: false, field: "host", message: generic });
    }
    for (const host of [
      "a",
      "build.example.test",
      "10.0.0.1",
      "fe80::1%eth0",
      "a_b-c",
      "[::1]",
      "[fe80::1%eth0]",
    ]) {
      expect(checkEntry({ ...valid, host }, []).ok, host).toBe(true);
    }
    expect(checkEntry({ ...valid, host: "a".repeat(253) }, []).ok).toBe(true);
    expect(fails({ ...valid, host: "a".repeat(254) })).toMatchObject({ field: "host" });
  });

  test("a user is 1 to 32 bytes of letters, digits, dot, underscore and dash, not starting with a dash", () => {
    const message =
      "Use at most 32 letters, digits, dots, underscores and dashes, not starting with a dash.";
    expect(checkEntry({ ...valid, user: "a".repeat(32) }, []).ok).toBe(true);
    for (const user of ["a".repeat(33), "-a", "a b", "é", 5, "a@b"]) {
      expect(fails({ ...valid, user })).toEqual({ ok: false, field: "user", message });
    }
  });

  test("a port is a whole number from 1 to 65535", () => {
    for (const port of [1, 22, 65535]) expect(checkEntry({ ...valid, port }, []).ok).toBe(true);
    for (const port of [0, -1, 65536, 1.5, "22", NaN, null]) {
      expect(fails({ ...valid, port })).toEqual({
        ok: false,
        field: "port",
        message: "Use a port from 1 to 65535.",
      });
    }
  });

  test("an identity file is absolute or starts with ~/, at most 1,024 bytes, no control character", () => {
    const message = "Use an absolute path or one starting with ~/, at most 1,024 bytes.";
    const long = (length: number) => "/" + "a".repeat(length - 1);
    expect(checkEntry({ ...valid, identityFile: long(1024) }, []).ok).toBe(true);
    for (const identityFile of [long(1025), "key", "~key", "./key", "/a\nb", "~/a\u0000", 4]) {
      expect(fails({ ...valid, identityFile })).toEqual({
        ok: false,
        field: "identityFile",
        message,
      });
    }
    expect(fails({ ...valid, identityFile: "/" + "é".repeat(512) })).toMatchObject({
      field: "identityFile",
    });
  });

  test("connectAtStart is a boolean, and the input an object", () => {
    expect(fails({ ...valid, connectAtStart: "yes" })).toMatchObject({ ok: false });
    for (const input of [null, undefined, "x", 3, []])
      expect(fails(input)).toMatchObject({ ok: false });
  });

  test("at most 32 entries can be saved", () => {
    const many = (count: number) =>
      Array.from({ length: count }, (_, index) =>
        other(`machine ${index}`, index.toString(16).padStart(12, "0")),
      );
    expect(maxEntries).toBe(32);
    expect(checkEntry(valid, many(31)).ok).toBe(true);
    expect(fails(valid, many(32))).toEqual({
      ok: false,
      message: "At most 32 connections can be saved.",
    });
  });

  test("the address for people is as entered", () => {
    expect(endpointOf({ host: "h" })).toBe("ssh://h");
    expect(endpointOf({ host: "[::1]", user: "u", port: 22 })).toBe("ssh://u@[::1]:22");
  });

  test("two entries reach a machine the same way when host, user, port and key agree", () => {
    const a: MachineEntry = { ...other("a"), user: "u", port: 1, identityFile: "/k" };
    expect(sameRoute(a, { ...a, name: "b", connectAtStart: false })).toBe(true);
    for (const change of [{ host: "x" }, { user: "v" }, { port: 2 }, { identityFile: "/j" }]) {
      expect(sameRoute(a, { ...a, ...change })).toBe(false);
    }
    expect(sameRoute(a, { ...a, user: undefined })).toBe(false);
  });
});
