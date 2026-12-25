import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { encodedKey, computerLineText, phoneLineText } from "../phones/key-lines.ts";
import { hubTakeCommand } from "../phones/program.ts";
import { lineCommand } from "./line-command.ts";

const id = (digit: string) => digit.repeat(32);
const [lamp, desk] = [new Uint8Array(32).fill(0xfb), new Uint8Array(32).fill(2)];
const gone = "WHALESHARK-HUB 1 gone\n";

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "whaleshark-line-"));
  mkdirSync(join(home, ".ssh"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function hubLine(publicKey: Uint8Array, line: string) {
  const node = join(home, "my node");
  writeFileSync(
    node,
    '#!/bin/sh\necho "$SSH_ORIGINAL_COMMAND $3"\nread -r s </proc/$$/stat; set -- ${s##*\\)}; echo $3 $4\ncat\nexit 7\n',
  );
  chmodSync(node, 0o755);
  const command = hubTakeCommand({ node, entry: "/m", dataDir: "/my data" }, line);
  return computerLineText({ kind: "hub", id: line, instance: "0a1b2c3d4e5f", publicKey, command });
}

const keep = (...lines: string[]) =>
  writeFileSync(join(home, ".ssh/authorized_keys"), `${lines.join("\n")}\n`);

function run(command: string, shell = "/bin/sh", path = process.env.PATH) {
  return spawnSync(shell, ["-c", command], {
    env: { HOME: home, SHELL: shell, PATH: path },
    input: "a\0b",
    encoding: "latin1",
  });
}

const shells = ["sh", "bash", "dash", "zsh", "fish", "tcsh", "ksh", "busybox"].flatMap((name) => {
  const found = spawnSync("/bin/sh", ["-c", `command -v ${name}`], { encoding: "utf8" });
  return found.status === 0 && name !== "busybox" ? [found.stdout.trim()] : [];
});

test.skipIf(process.platform !== "linux").each(shells)(
  "a login shell %s runs the program of the key's own line, with its word and what is sent",
  (shell) => {
    keep("# mine", hubLine(desk, id("d")), phoneLineText(id("e"), lamp), hubLine(lamp, id("a")));
    const { stdout, stderr, status } = run(lineCommand(encodedKey(lamp), "hub-mcp"), shell);
    const [said, groups, rest] = stdout.split("\n");
    expect([said, rest, stderr, status]).toEqual([`hub-mcp ${id("a")}`, "a\0b", "", 7]);
    const [group, session] = groups!.split(" ");
    expect(group).toBe(session);
  },
);

test.skipIf(process.platform !== "linux").each(["with perl alone", "with neither"])(
  "the program starts on a computer without setsid, %s",
  (which) => {
    const bin = join(home, "bin");
    mkdirSync(bin);
    const programs = ["sh", "grep", "head", "cat", "sort", "wc", "perl"];
    for (const name of which === "with neither" ? programs.slice(0, -1) : programs) {
      const { stdout } = spawnSync("/bin/sh", ["-c", `command -v ${name}`], { encoding: "utf8" });
      if (stdout) symlinkSync(stdout.trim(), join(bin, name));
    }
    keep(hubLine(lamp, id("a")));
    const { stdout, stderr } = run(lineCommand(encodedKey(lamp), "hub-take"), "/bin/sh", bin);
    expect([stdout.split("\n")[0], stderr]).toEqual([`hub-take ${id("a")}`, ""]);
  },
);

test("a key without a line of its own runs nothing", () => {
  const command = lineCommand(encodedKey(lamp), "hub-take");
  expect(run(command)).toMatchObject({ stdout: gone, stderr: "" });
  const line = hubLine(lamp, id("a"));
  for (const other of [
    hubLine(desk, id("d")),
    `# ${line}`,
    phoneLineText(id("e"), lamp),
    line.replace(/ whaleshark-hub-.*/, " theirs"),
    line.replace("restrict,", 'restrict,from="192.0.2.1",'),
  ]) {
    keep(other);
    expect(run(command), other).toMatchObject({ stdout: gone, stderr: "" });
  }
});

test("takes nothing but a key and a word", () => {
  for (const key of ["", "a b", "a'b", "$(id)", 'a"', "a.b"])
    expect(() => lineCommand(key, "hub-take"), key).toThrow(RangeError);
  for (const word of ["", "a b", "a;id", "a'"])
    expect(() => lineCommand("AAAA", word), word).toThrow(RangeError);
});
