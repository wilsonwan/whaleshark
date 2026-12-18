import { execFileSync } from "node:child_process";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import { temporaryFolder } from "../test-support.ts";
import { unitText } from "../unit.ts";
import { makeBundle } from "./test-bundle.ts";
import { describeProgram, maxUnitBytes, parseExecStart } from "./unit-program.ts";

let root: string;
let removeRoot: () => Promise<void>;

beforeEach(async () => {
  ({ path: root, remove: removeRoot } = await temporaryFolder());
});

afterEach(async () => {
  await removeRoot();
});

function unitFile(text: string): string {
  const path = join(root, "unit.service");
  writeFileSync(path, text);
  return path;
}

function unitFor(nodePath: string, entryPath: string): string {
  return unitFile(unitText({ nodePath, entryPath }));
}

describe("describeProgram", () => {
  test("a unit that runs the node of current names the bundle and its version", () => {
    const program = join(root, "program");
    makeBundle(join(program, "0.0.7"), { version: "0.0.7" });
    symlinkSync("0.0.7", join(program, "current"));
    const file = unitFor(join(program, "current", "node"), join(program, "current", "lib/main.js"));
    expect(describeProgram(file, program)).toBe(`bundle 0.0.7 at ${program}`);
  });

  test("a program folder with a % in its name is recognised", () => {
    const program = join(root, "50% off");
    makeBundle(join(program, "0.0.7"), { version: "0.0.7" });
    symlinkSync("0.0.7", join(program, "current"));
    const file = unitFor(join(program, "current", "node"), join(program, "current", "lib/main.js"));
    expect(describeProgram(file, program)).toBe(`bundle 0.0.7 at ${program}`);
  });

  test("a current whose manifest cannot be read says so", () => {
    const program = join(root, "program");
    mkdirSync(program);
    const file = unitFor(join(program, "current", "node"), join(program, "current", "lib/main.js"));
    expect(describeProgram(file, program)).toMatch(
      new RegExp(
        `^bundle at ${program}, whose version cannot be read: "Cannot read .*bundle\\.json`,
      ),
    );
  });

  test("the reason a manifest cannot be read is cut", () => {
    const program = join(root, "p".repeat(200), "q".repeat(200));
    mkdirSync(program, { recursive: true });
    const file = unitFor(join(program, "current", "node"), join(program, "current", "lib/main.js"));
    const line = describeProgram(file, program);
    expect(line).toMatch(/"\.\.\.$/);
    expect(line.length).toBeLessThan(program.length + 300);
  });

  test("a unit that runs a checkout's main.ts names the checkout", () => {
    const file = unitFor("/opt/node/bin/node", "/home/user/whaleshark/apps/server/src/main.ts");
    expect(describeProgram(file, join(root, "program"))).toBe(
      'checkout at "/home/user/whaleshark"',
    );
  });

  test("a checkout whose folder is long is cut", () => {
    const folder = `/home/${"c".repeat(400)}`;
    const line = describeProgram(
      unitFor("/opt/node/bin/node", `${folder}/apps/server/src/main.ts`),
      join(root, "program"),
    );
    expect(line).toMatch(/^checkout at "\/home\/c+"\.\.\.$/);
    expect(line.length).toBeLessThan(260);
  });

  test("any other unit shows its executable, quoted", () => {
    const file = unitFor("/opt/node/bin/node", "/srv/other/main.js");
    expect(describeProgram(file, join(root, "program"))).toBe('other: "/opt/node/bin/node"');
  });

  test("a long executable is cut and what is not printable is escaped", () => {
    const file = unitFile(`ExecStart="/${"a".repeat(300)}" run\n`);
    const line = describeProgram(file, join(root, "program"));
    expect(line).toBe(`other: "/${"a".repeat(199)}"...`);
    expect(describeProgram(unitFile('ExecStart="/a b"\n'), root)).toBe('other: "/a\\u2028b"');
  });

  test("an executable that is not quoted is read up to the first space", () => {
    expect(describeProgram(unitFile("ExecStart=/usr/bin/true --flag\n"), root)).toBe(
      'other: "/usr/bin/true"',
    );
  });

  test("no unit means none", () => {
    expect(describeProgram(join(root, "missing.service"), root)).toBe("none");
  });

  test("a unit that is a folder cannot be read", () => {
    mkdirSync(join(root, "folder.service"));
    expect(describeProgram(join(root, "folder.service"), root)).toMatch(
      /^unknown, the unit cannot be read: /,
    );
  });

  test("a unit that is a pipe nobody writes to is not waited for", () => {
    const pipe = join(root, "pipe.service");
    execFileSync("mkfifo", [pipe]);
    expect(describeProgram(pipe, root)).toMatch(/^unknown, /);
  });

  test("a unit without ExecStart is unknown", () => {
    expect(describeProgram(unitFile("[Service]\n"), root)).toBe(
      "unknown, the unit has no ExecStart",
    );
  });

  test("a unit of exactly the limit is read and one byte more is not", () => {
    const head = 'ExecStart="/opt/node/bin/node"\n#';
    const fits = head + "x".repeat(maxUnitBytes - head.length);
    expect(Buffer.byteLength(fits)).toBe(maxUnitBytes);
    expect(describeProgram(unitFile(fits), root)).toBe('other: "/opt/node/bin/node"');
    expect(describeProgram(unitFile(`${fits}x`), root)).toBe(
      `unknown, the unit is larger than ${maxUnitBytes} bytes`,
    );
  });
});

describe("parseExecStart", () => {
  test("undoes the quoting of the executable and of each argument", () => {
    const checkout = String.raw`/home/user/my "odd" \ 50% $HOME/whaleshark`;
    const text = unitText({
      nodePath: "/opt/node $v 26%/bin/node",
      entryPath: `${checkout}/main.ts\nnexté`,
    });
    const value =
      text
        .split("\n")
        .find((line) => line.startsWith("ExecStart="))
        ?.slice(10) ?? "";
    expect(parseExecStart(value)).toEqual({
      executable: "/opt/node $v 26%/bin/node",
      args: ["--disable-sigusr1", `${checkout}/main.ts\nnexté`, "run"],
    });
  });
});
