import { readFile } from "node:fs/promises";
import { expect, test, vi } from "vite-plus/test";
import { active, cliProcesses, cliProgram } from "./cli-processes.ts";

const folder = "/work/harbour";
const old = { reference: "tide", folder, title: "Tide", updated: 0 };
const recent = { ...old, updated: Date.now() };
const terminal = { pid: 7, name: "codex", args: [], cwd: folder };

test("a known status wins, and only an unknown result uses the time", () => {
  expect(active({ ...old, active: true }, "codex", folder, [])).toBe(true);
  expect(active({ ...recent, active: false }, "codex", folder, [terminal])).toBe(false);
  expect(active(recent, "codex", folder, [])).toBe(false);
  expect(active(recent, "codex", folder, undefined)).toBe(true);
  expect(active(old, "codex", folder, undefined)).toBe(false);
  expect(active(recent, "codex", folder, [{ ...terminal, cwd: undefined }])).toBe(true);
});

test("match the program and folder unless a specific conversation is named", () => {
  expect(active(old, "codex", folder, [terminal])).toBe(true);
  expect(active(recent, "pi", folder, [terminal])).toBe(false);
  expect(active(recent, "codex", folder, [{ ...terminal, args: ["resume", "tides"] }])).toBe(false);
  expect(
    active(old, "codex", folder, [{ ...terminal, cwd: "/elsewhere", args: ["resume", "tide"] }]),
  ).toBe(true);
  expect(
    active(old, "codex", folder, [{ ...terminal, cwd: "/elsewhere", args: ["--cd=" + folder] }]),
  ).toBe(true);
  expect(active(old, "codex", folder, [{ ...terminal, args: ["--cd", "/elsewhere"] }])).toBe(false);
});

test("live session records take precedence over the working folder", () => {
  const programs = [{ ...terminal, name: "claude", pid: 11 }];
  const sessions = new Map([
    [11, "tide"],
    [12, "ebb"],
  ]);
  expect(active({ ...old, sessions }, "claude", folder, programs)).toBe(true);
  expect(active({ ...recent, sessions, reference: "ebb" }, "claude", folder, programs)).toBe(false);
});

test("a held thread file takes precedence over the working folder", () => {
  const programs = [{ ...terminal, threads: new Set(["ebb"]) }];
  expect(active(recent, "codex", folder, programs)).toBe(false);
  expect(active({ ...old, reference: "ebb" }, "codex", "/elsewhere", programs)).toBe(true);
});

test("Bun identifies the same script with and without run", () => {
  expect(cliProgram("bun", ["run", "/tools/agent.ts", "--session", "tide"])).toEqual(
    cliProgram("bun", ["/tools/agent.ts", "--session", "tide"]),
  );
});

test("Node options with separate values do not replace the script", () => {
  expect(
    cliProgram("node", [
      "--require",
      "dotenv/config",
      "-r",
      "extra",
      "--import",
      "setup",
      "agent.js",
      "--resume",
      "tide",
    ]),
  ).toEqual(cliProgram("node", ["agent.js", "--resume", "tide"]));
});

vi.mock("node:fs/promises", () => ({
  readdir: async () => [String(process.pid)],
  stat: async () => ({ uid: process.getuid?.() }),
  readFile: vi.fn(),
  readlink: async () => folder,
}));

test.runIf(process.platform === "linux")(
  "inaccessible processes leave activity unknown but exited ones do not",
  async () => {
    for (const code of ["ENOENT", "ESRCH", "EACCES", "EPERM"]) {
      vi.mocked(readFile).mockRejectedValue(Object.assign(new Error(code), { code }));
      const programs = await cliProcesses(["pi"]);
      expect(active(recent, "pi", folder, programs)).toBe(code === "EACCES" || code === "EPERM");
      expect(active(old, "pi", folder, programs)).toBe(false);
    }
  },
);

test.runIf(process.platform === "linux")(
  "a hidden script leaves activity unknown even if the runtime name is readable",
  async () => {
    for (const name of ["node", "nodejs", "bun", "editor"]) {
      vi.mocked(readFile)
        .mockRejectedValueOnce(Object.assign(new Error(), { code: "EACCES" }))
        .mockResolvedValueOnce(name + "\n");
      const programs = await cliProcesses(["pi"]);
      expect(active(recent, "pi", folder, programs)).toBe(name !== "editor");
      expect(active(old, "pi", folder, programs)).toBe(false);
    }
  },
);

test.runIf(process.platform === "linux")(
  "print mode matches a resumed conversation without claiming the folder",
  async () => {
    vi.mocked(readFile).mockResolvedValueOnce("claude\0--print\0--resume\0tide\0");
    const programs = await cliProcesses(["claude"]);
    expect(active(old, "claude", folder, programs)).toBe(true);
    expect(active({ ...recent, reference: "ebb" }, "claude", folder, programs)).toBe(false);
  },
);

test("short print mode requires a conversation match for Claude and Pi", () => {
  for (const name of ["claude", "pi"]) {
    const print = { ...terminal, name, args: ["-p", "question"] };
    expect(active(old, name, folder, [print])).toBe(false);
    expect(
      active(old, name, folder, [{ ...print, args: [...print.args, "--resume", "tide"] }]),
    ).toBe(true);
  }
  expect(active(old, "codex", folder, [{ ...terminal, args: ["-p", "profile"] }])).toBe(true);
});

test.runIf(process.platform === "linux")(
  "a runtime alone in the command line leaves the script unknown",
  async () => {
    for (const runtime of ["node", "nodejs", "bun"]) {
      vi.mocked(readFile).mockResolvedValueOnce(runtime + "\0");
      const programs = await cliProcesses(["pi"]);
      expect(active(recent, "pi", folder, programs)).toBe(true);
      expect(active(old, "pi", folder, programs)).toBe(false);
    }
  },
);
