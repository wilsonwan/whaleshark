import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, onTestFinished, test, vi } from "vite-plus/test";
import { piProviders } from "./agent-setup/pi-providers.ts";
import { SetupProcess } from "./agent-setup/process.ts";
import { AgentEnvironments, environmentReader } from "./agent-environment.ts";
import { agents } from "./agents.ts";
import { installedCodex } from "./codex.ts";
import { plainText } from "./clean-text.ts";
import { readProgramVersion } from "./agent-versions.ts";
import { counterReader } from "./computer-counters.ts";
import { findAdb, startAdb } from "./devices/android-tools.ts";
import { ChildEngine, engineProgramPath } from "./dictation/child-engine.ts";
import { GhRunner } from "./forge-run.ts";
import { gitEnvironment, gitOptions, gitRunner } from "./git-run.ts";
import { generateKey, openLineToHub, startSsh } from "./hub/courier.ts";
import { limitsCommand } from "./limits-command.ts";
import { commandEnvironment, startCommand, type Command } from "./mcp/command.ts";
import { runTool } from "./phones/ssh.ts";
import { TestJobs } from "./test-jobs.ts";
import { TestClock } from "./test-sessions.ts";
import { Programs } from "./program.ts";
import { VoiceEngine, voiceProgramPath } from "./read-aloud/voice-engine.ts";
import { HostedTerminal } from "./terminals/hosted-terminal.ts";
import { Terminals } from "./terminals/terminals.ts";
import { systemSessionClock as clock } from "./timeline.ts";
import { windowsDataDir } from "./windows-data-dir.ts";

const calls = vi.hoisted(() => ({
  spawn: vi.fn(),
  execFile: vi.fn(),
  fork: vi.fn(),
  pty: vi.fn(),
}));

vi.mock("node:child_process", async (load) => ({
  ...(await load<typeof import("node:child_process")>()),
  spawn: calls.spawn,
  execFile: calls.execFile,
  fork: calls.fork,
}));
vi.mock("node-pty", () => ({ spawn: calls.pty }));

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});

function folder() {
  const dir = mkdtempSync(join(tmpdir(), "starts-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function output(text: string, pid?: number) {
  calls.spawn.mockImplementationOnce(() => {
    const child = Object.assign(new EventEmitter(), {
      pid,
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
    });
    queueMicrotask(() => {
      child.stdout.end(text);
      child.stderr.end();
      if (pid === undefined) child.emit("exit", 0);
      child.emit("close", 0);
    });
    return child;
  });
}

function jobsForStarts() {
  const jobs = new TestJobs();
  jobs.launch = calls.spawn;
  return jobs;
}

const signal = new AbortController().signal;
const bin = "D:\\Some Tools";
const root = "C:\\Windows";
const cmd = root + "\\System32\\cmd.exe";
const launcher = '@SET "NODE_PATH=D:\\libs"\n@node --no-warnings "%~dp0app.js" %*';
const hidden = { windowsHide: true, detached: false };
const stopped = new Error("Stopped at the start call");

describe.each(["Linux", "macOS", "Windows launcher", "Windows batch"])("%s", (kind) => {
  const windows = kind.startsWith("Windows");
  const batch = kind === "Windows batch";
  const path = windows ? bin : "/tools";
  const env = { PATH: path, SystemRoot: root };
  const system = new Programs(
    windows,
    {
      isFile: (file) =>
        windows ? file.endsWith(".CMD") || file === bin + "\\node.EXE" : file.startsWith("/tools/"),
      checkExecute: () => {},
      readLauncher: () => (batch ? undefined : launcher),
    },
    windows ? { jobs: jobsForStarts() } : undefined,
  );
  const exec = windows ? calls.spawn : calls.execFile;

  function expected(
    name: string,
    args: string[],
    options: { env?: NodeJS.ProcessEnv; [key: string]: unknown },
    pty = false,
  ) {
    if (!windows) return [name, args, options];
    const file = win32.isAbsolute(name) ? name : bin + "\\" + name + ".CMD";
    const source = options.env ?? process.env;
    if (!batch)
      return [
        bin + "\\node.EXE",
        ["--no-warnings", win32.join(win32.dirname(file), "app.js"), ...args],
        {
          ...options,
          ...hidden,
          env: { ...source, NODE_PATH: "D:\\libs" },
        },
      ];
    const words = ["/d", "/s", "/c", '""' + [file, ...args].join('" "') + '""'];
    return [
      cmd,
      pty ? words.join(" ") : words,
      {
        ...options,
        ...hidden,
        windowsVerbatimArguments: true,
        env: { ...source, NoDefaultCurrentDirectoryInExePath: "1" },
      },
    ];
  }

  function inherited() {
    vi.stubEnv("PATH", path);
    vi.stubEnv("SystemRoot", root);
    vi.stubEnv("PATHEXT", ".EXE;.CMD");
  }

  test("version probe", async () => {
    output("agent 3.0.1");
    const args = ["two words"];
    const command = windows ? bin + "\\agent.CMD" : "/tools/agent";
    expect(await readProgramVersion({ command, args, env, cwd: path, clock, system })).toEqual([
      3, 0, 1,
    ]);
    expect(calls.spawn.mock.calls).toEqual([
      expected(command, [...args, "--version"], {
        cwd: path,
        env,
        detached: true,
        shell: false,
        stdio: ["ignore", "pipe", "ignore"],
      }),
    ]);
  });

  test("Git uses the same system for the version and a local command with a private index", async () => {
    output("git version 2.49.1");
    output("done", 10);
    const run = gitRunner({ clock, environment: async () => env, system });
    const args = ["status", "two words"];
    await run({
      args,
      cwd: path,
      localOnly: true,
      indexFile: "index",
      startedAt: clock.now(),
      timeLimitMs: 5000,
      maxStdout: 100,
      overflow: "fail",
    });
    const base = gitEnvironment(env);
    const common = windows ? [...gitOptions, "-c", "core.longpaths=true"] : gitOptions;
    expect(calls.spawn.mock.calls).toEqual([
      expected("git", [...common, "--version"], {
        cwd: "/",
        env: base,
        detached: true,
        shell: false,
        stdio: ["ignore", "pipe", "ignore"],
      }),
      expected("git", [...common, ...args], {
        cwd: path,
        env: { ...base, GIT_INDEX_FILE: "index", GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "" },
        detached: true,
        shell: false,
        stdio: ["pipe", "pipe", "pipe"],
      }),
    ]);
  });

  test("the forge tool uses the same system for version, protocol and API requests", async () => {
    output("gh version 2.62.0", 10);
    output("ssh", 11);
    output("HTTP/2.0 200 OK\r\n\r\n{}", 12);
    const runner = new GhRunner({ clock, environment: async () => env, system, log: vi.fn() });
    const request = { startedAt: clock.now(), signal };
    expect(await runner.cloneTool(request)).toMatchObject({ protocol: "ssh" });
    await runner.api(request, "readIssue", "repos/test/project/issues/1", (json) => json);
    const command = windows ? bin + "\\gh.CMD" : "/tools/gh";
    const options = {
      cwd: "/",
      detached: true,
      env: {
        ...env,
        GH_PROMPT_DISABLED: "1",
        GH_NO_UPDATE_NOTIFIER: "1",
        GH_NO_EXTENSION_UPDATE_NOTIFIER: "1",
        GH_SPINNER_DISABLED: "1",
        NO_COLOR: "1",
        CLICOLOR: "0",
        PAGER: "cat",
        LC_MESSAGES: "C",
      },
    };
    expect(calls.spawn.mock.calls).toEqual([
      expected(command, ["--version"], options),
      expected(command, ["config", "get", "git_protocol", "--host", "github.com"], options),
      expected(
        command,
        ["api", "repos/test/project/issues/1", "--hostname", "github.com", "--include"],
        options,
      ),
    ]);
  });

  if (batch) {
    test("forge explains a batch refusal without starting the refused command or exposing input", async () => {
      const log = vi.fn();
      const runner = new GhRunner({
        clock,
        environment: async () => ({ ...env, TOKEN: "private-value" }),
        system,
        log,
      });
      output("gh version 2.62.0", 10);
      for (const [endpoint, message] of [
        [
          "repos/private-value%20",
          "Cannot pass a line break, NUL, double quote, % or ! to a Windows batch file.",
        ],
        [
          "repos/" + "private-value".repeat(650),
          "The command line is too long for a Windows batch file.",
        ],
      ] as const) {
        await expect(
          runner.api({ startedAt: clock.now(), signal }, "readIssue", endpoint, (json) => json),
        ).rejects.toMatchObject({ code: "forge_unavailable", message });
      }
      expect(calls.spawn).toHaveBeenCalledTimes(1);
      expect(calls.spawn.mock.calls[0]![1]).toContain('""' + bin + '\\gh.CMD" "--version""');
      expect(JSON.stringify(log.mock.calls)).not.toContain("private-value");
    });
  }

  test("limits probe keeps the isolated folder and removed variables", async () => {
    output("plan");
    const args = ["usage"];
    const source = { ...env, DISABLED: undefined };
    expect(
      await limitsCommand(
        "agent",
        args,
        signal,
        "probe-",
        () => source,
        "bytes",
        undefined,
        system,
      ),
    ).toBe("plan");
    expect(calls.spawn.mock.calls).toEqual([
      expected("agent", args, {
        cwd: expect.any(String),
        env: source,
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
      }),
    ]);
  });

  test("MCP finds the tool in the filtered child environment", async () => {
    const command: Command = {
      kind: "command",
      command: "tool",
      args: ["two words"],
      env: {},
      secretEnv: ["TOKEN"],
    };
    const childEnv = commandEnvironment(
      { ...env, OTHER: "private" },
      command,
      { TOKEN: "key" },
      system,
    );
    expect(childEnv).toEqual({ PATH: path, TOKEN: "key", ...(windows && { SystemRoot: root }) });
    output("");
    const child = startCommand(
      {
        command,
        env: childEnv,
        folder: path,
        session: "s",
        server: "m",
        processes: { add: vi.fn(), remove: vi.fn() },
        log: vi.fn(),
        output: vi.fn(),
        ended: vi.fn(),
      },
      system,
    );
    await child?.stop();
    expect(calls.spawn.mock.calls).toEqual([
      expected(windows ? "tool" : "/tools/tool", command.args, {
        cwd: path,
        env: childEnv,
        detached: true,
        shell: false,
        stdio: "pipe",
      }),
    ]);
  });

  test("adb starts with the selected SDK tool", async () => {
    const adb = windows
      ? await findAdb({ ...env, Android_Home: "D:\\SDK" }, "C:\\Home", undefined, system)
      : "/tools/adb";
    expect(adb).toBe(windows ? "D:\\SDK\\platform-tools\\adb.CMD" : "/tools/adb");
    output("");
    await startAdb(adb!, env, system);

    const call = expected(adb!, ["start-server"], { env, stdio: "ignore", timeout: 15000 });
    expect(calls.spawn.mock.calls).toEqual([call]);
  });

  test("setup pseudo-terminal keeps the batch line verbatim", () => {
    const args = ["login", "two words"];
    calls.pty.mockImplementationOnce(() => {
      throw stopped;
    });
    expect(
      () =>
        new SetupProcess(
          {
            command: "agent",
            args,
            env,
            cwd: path,
            clock,
            limitMs: 100,
            onText: vi.fn(),
            onEnd: vi.fn(),
          },
          system,
        ),
    ).toThrow(stopped);
    expect(calls.pty.mock.calls).toEqual([
      expected(
        "agent",
        args,
        {
          name: undefined,
          cols: 100,
          rows: 30,
          env,
          cwd: path,
        },
        true,
      ),
    ]);
  });

  test("the terminal host starts detached on Unix and within the server's job on Windows", async () => {
    inherited();
    const args = ["host.js"];
    calls.spawn.mockImplementationOnce(() => {
      throw stopped;
    });
    const terminals = new Terminals({
      clock,
      system,
      dataDir: folder(),
      log: vi.fn(),
      folder: async () => path,
      shell: () => "sh",
      environment: async () => env,
      launch: () => ({ kind: "detached", command: "host", args }),
    });
    const creating = terminals.create({ session: "s" }, { cols: 80, rows: 24 }, "user");
    await expect(creating).rejects.toThrow(stopped);
    if (windows) {
      expect(calls.spawn).toHaveBeenCalledTimes(1);
      expect(calls.spawn.mock.calls[0]![2]).toMatchObject({ detached: false, stdio: "ignore" });
      return;
    }
    expect(calls.spawn.mock.calls).toEqual([
      expected("host", args, { detached: true, stdio: "ignore", cwd: "/" }),
    ]);
  });

  test("SSH runs with only absolute search folders", () => {
    inherited();
    vi.stubEnv("PATH", (windows ? ".;relative;" : ".:relative:") + path);
    startSsh(path, "user", { address: "192.0.2.1", port: 22 }, "hub-take", { system });

    const [file, args, options] = calls.spawn.mock.calls[0]!;
    expect(file).toBe(batch ? cmd : windows ? bin + "\\node.EXE" : "ssh");
    if (batch)
      expect(args).toEqual([
        "/d",
        "/s",
        "/c",
        expect.stringMatching(/^""D:\\Some Tools\\ssh\.CMD" .* "hub-take""$/),
      ]);
    else {
      if (windows) expect(args.slice(0, 2)).toEqual(["--no-warnings", bin + "\\app.js"]);
      expect(args.at(-1)).toBe("hub-take");
    }
    expect(options.env.PATH).toBe(path);
    expect(options.env.LC_ALL).toBe("C");
    expect(options.windowsHide).toBe(windows ? true : undefined);
    expect(options.windowsVerbatimArguments).toBe(batch ? true : undefined);
  });

  test("phone tools preserve timeouts and absolute PATH entries", async () => {
    const args = ["-T", "5"];
    if (windows) output("out");
    else
      calls.execFile.mockImplementationOnce((_file, _args, _options, done) =>
        done(null, "out", ""),
      );
    const source = { ...env, PATH: (windows ? ".;relative;" : ".:relative:") + path };
    expect(
      await runTool("ssh-keyscan", args, { timeoutMs: 500, env: source, signal }, system),
    ).toMatchObject({ code: 0, stdout: "out" });
    expect(exec.mock.calls[0]!.slice(0, 3)).toEqual(
      expected("ssh-keyscan", args, {
        env: { ...env, LC_ALL: "C" },
        timeout: 500,
        killSignal: "SIGKILL",
        maxBuffer: 1024 * 1024,
        signal,
      }),
    );
  });

  test("hub and link key generation preserves the empty argument", async () => {
    inherited();
    if (windows) output("");
    else calls.execFile.mockImplementationOnce((_file, _args, _options, done) => done(null));
    await generateKey(path, "comment", system);
    expect(exec.mock.calls[0]!.slice(0, 3)).toEqual(
      expected("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "comment", "-f", "key"], {
        cwd: path,
        timeout: 60000,
      }),
    );
  });

  test("Pi provider discovery preserves its extension and limits", async () => {
    const home = folder();
    const source = { ...env, HOME: home };
    exec.mockImplementationOnce(() => {
      throw stopped;
    });
    await expect(
      piProviders(
        { agent: "pi", action: "list" },
        { command: "pi", args: [] },
        source,
        home,
        system,
      ),
    ).rejects.toThrow(/Pi providers/);
    const args = exec.mock.calls[0]![1] as string[];
    const script = batch ? /"([^"]+providers\.js)""$/.exec(args[3]!)?.[1] : args.at(-1);
    expect(script).toMatch(/providers\.js$/);
    expect(exec.mock.calls[0]!.slice(0, 3)).toEqual(
      expected("pi", ["--mode", "rpc", "--no-session", "--extension", script!], {
        env: source,
        cwd: home,
        timeout: 15000,
        maxBuffer: 256 * 1024,
        killSignal: "SIGKILL",
      }),
    );
  });
});

describe.each(["pwsh.exe", "powershell.exe", "bash.exe", "sh"])(
  "terminal launches with %s",
  (name) => {
    const windows = name !== "sh";
    const shell = windows ? bin + "\\" + name : "/tools/fish";
    const windowsShell =
      name === "bash.exe"
        ? "git-bash"
        : name === "pwsh.exe"
          ? "pwsh"
          : windows
            ? "powershell"
            : undefined;
    const path = windows ? bin : "/tools";
    const cwd = windows ? "D:\\Project & Files" : "/project & files";
    const env = {
      Path: path,
      SHELL: shell,
      TERM: "xterm-256color",
      COLORTERM: "truecolor",
      WHALESHARK_TERMINAL: "t",
      WHALESHARK_TERMINAL_LAUNCH: "mark",
    };
    const system = new Programs(windows, {
      isFile: (file) =>
        windows
          ? file === bin + "\\powershell.exe" || file === bin + "\\" + name
          : file === shell || file === "/bin/sh",
      checkExecute: vi.fn(),
      readLauncher: vi.fn(),
    });
    const settings = {
      name: "xterm-256color",
      cols: 100,
      rows: 28,
      env,
      cwd,
      encoding: null,
      ...(windows && hidden),
    };

    function launch(command?: { name: string; line: string }, job?: string) {
      const record = {
        id: "t",
        launchMark: "mark",
        number: 1,
        target: { session: "s" },
        name: "Terminal",
        command,
        job,
        title: null,
        folder: cwd,
        startedBy: "user" as const,
        cols: 100,
        rows: 28,
        state: "running" as const,
        offset: 0,
        agentInputAt: null,
        createdAt: 1,
      };
      calls.pty.mockImplementationOnce(() => {
        throw stopped;
      });
      expect(
        () =>
          new HostedTerminal(
            { record, shell, windowsShell, env, clock, onOutput: vi.fn(), onChanged: vi.fn() },
            system,
          ),
      ).toThrow(stopped);
    }

    test.each([undefined, "Build"])("opens a prompt without a command (job %s)", (job) => {
      launch(undefined, job);
      expect(calls.pty.mock.calls).toEqual([
        [windows ? bin + "\\" + name : shell, name === "bash.exe" ? ["-i"] : [], settings],
      ]);
    });

    function expectBashCommand(line: string) {
      const { argsToCommandLine } = createRequire(import.meta.url)(
        "node-pty/lib/windowsPtyAgent.js",
      ) as { argsToCommandLine: (file: string, args: string | string[]) => string };
      const [file, args] = calls.pty.mock.calls[0]! as [string, string | string[]];
      const command = argsToCommandLine(file, args);
      const source = /^"[^"]+" -c "((?:[^"\\]|\\.)*)"$/.exec(command)?.[1];
      // Inside a quoted argument MSYS unescapes both paired backslashes and escaped quotes.
      expect(source?.replace(/\\([\\"])/g, "$1")).toBe(line);
      expect(calls.pty.mock.calls).toEqual([[shell, expect.any(String), settings]]);
    }

    if (name === "bash.exe")
      test.each([
        '"./My Scripts/build.sh" "release"',
        String.raw`sed 's/\\/\//g' paths.txt`,
        String.raw`"C:\My Scripts\build.sh" "\\server\build files"`,
        "echo done\\",
        "./setup.sh",
      ])("node-pty passes one unchanged source argument to Git Bash for %s", (line) => {
        launch({ name: "Build", line });
        expectBashCommand(line);
      });

    test("passes the exact saved source once even if the selected shell fails to start", () => {
      const line = "  & 'C:\\My Tools\\say' \"$name `\"hello`\"\" | echo '50% ! #! café 船 🐋'  ";
      launch({ name: "Build", line });
      if (name === "bash.exe") expectBashCommand(line);
      else if (windows) {
        const encoded = calls.pty.mock.calls[0]![1][3];
        expect(calls.pty.mock.calls).toEqual([
          [bin + "\\" + name, ["-NoLogo", "-NoProfile", "-EncodedCommand", encoded], settings],
        ]);
        expect(Buffer.from(encoded, "base64").toString("utf16le")).toBe(line);
      } else {
        expect(calls.pty.mock.calls).toEqual([["/bin/sh", ["-c", line], settings]]);
      }
    });
  },
);

test.each([false, true])(
  "Node engine forks keep IPC and hide only Windows consoles (windows=%s)",
  async (windows) => {
    const system = new Programs(windows, {
      isFile: vi.fn(),
      checkExecute: vi.fn(),
      readLauncher: vi.fn(),
    });
    const options = { system, program: () => ({ backend: "real" as const }), log: vi.fn() };
    calls.fork.mockImplementation(() => {
      throw stopped;
    });
    const engine = new ChildEngine(options);
    await expect(engine.describe()).rejects.toThrow(stopped);
    const voice = new VoiceEngine({ ...options, onState: vi.fn() });
    try {
      await expect(
        voice.speak(
          { model: "model", tokenizer: "tokens", lexicons: [], voices: {} },
          "hi",
          "voice",
          1,
          signal,
        ),
      ).rejects.toThrow(stopped);
    } finally {
      voice.close();
    }
    const common = {
      serialization: "advanced",
      execArgv: [],
      ...(windows && { windowsHide: true }),
    };
    expect(calls.fork.mock.calls).toEqual([
      [engineProgramPath, ["real"], { ...common, stdio: ["ignore", "pipe", "pipe", "ipc"] }],
      [
        voiceProgramPath,
        ["real"],
        { ...common, stdio: ["ignore", "ignore", "pipe", "ipc"], env: process.env },
      ],
    ]);
  },
);

test("Windows data folder checks run hidden, bounded PowerShell with a literal path", async () => {
  vi.stubEnv("SystemRoot", root);
  vi.stubEnv("PATHEXT", ".EXE");
  const exe = root + "\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
  const system = new Programs(
    true,
    {
      isFile: (file) => file === exe,
      checkExecute: vi.fn(),
      readLauncher: vi.fn(),
    },
    { jobs: jobsForStarts() },
  );
  const start = vi.spyOn(system, "start");
  const path = "D:\\Two words\\O'Brien & $(echo hi); [data] %TEMP%!";
  const windows = windowsDataDir(system);
  output("");
  await windows.create(path);
  output("output");
  expect(await windows.read(path)).toBe("output");
  const env = { ...process.env, WHALESHARK_DATA_DIR: path };
  const scripts = start.mock.calls.map(([, args]) => args[3]);
  expect(scripts).toHaveLength(2);
  for (const [index, script] of scripts.entries()) {
    expect(script).toContain("$env:WHALESHARK_DATA_DIR");
    expect(script).not.toContain(path);
    expect(script).toContain("WindowsIdentity]::GetCurrent().User");
    const args = ["-NoProfile", "-NonInteractive", "-Command", script];
    expect(start.mock.calls[index]).toEqual([exe, args, env]);
    expect(calls.spawn.mock.calls[index]).toEqual([
      exe,
      args,
      { ...hidden, env, timeout: 10_000, killSignal: "SIGKILL", maxBuffer: 64 * 1024 },
    ]);
  }
  expect(scripts[0]).toContain("SetAccessRuleProtection($true, $false)");
  expect(scripts[0]).toContain(
    "$user, 'FullControl', 'ContainerInherit, ObjectInherit', 'None', 'Allow'",
  );
  expect(scripts[0]).toContain("CreateDirectory($path, $security)");
  expect(scripts[1]).toContain("ReparsePoint");
  expect(scripts[1]).toContain("GetAccessControl($path)");
  expect(scripts[1]).toContain("DiscretionaryAcl");
  expect(scripts[1]).not.toMatch(/SetOwner|SetAccess|CreateDirectory/);
  calls.spawn.mockImplementationOnce(() => {
    throw stopped;
  });
  await expect(windows.read(path)).rejects.toThrow(stopped);
});

test("the Windows counter reader resolves PowerShell and hides it", async () => {
  vi.stubEnv("PATH", bin);
  vi.stubEnv("PATHEXT", ".EXE");
  const exe = bin + "\\powershell.exe";
  const system = new Programs(true, {
    isFile: (file) => file === exe,
    checkExecute: vi.fn(),
    readLauncher: vi.fn(),
  });
  output("");
  await counterReader(system)(true, new Map(), undefined);
  expect(calls.spawn.mock.calls).toEqual([
    [
      exe,
      ["-NoProfile", "-NonInteractive", "-Command", expect.stringContaining("Get-CimInstance")],
      { ...hidden, stdio: ["pipe", "pipe", "ignore"] },
    ],
  ]);
});

test("missing Windows programs keep the runner's unavailable results without starting a child", async () => {
  const system = new Programs(true, {
    isFile: () => false,
    checkExecute: vi.fn(),
    readLauncher: vi.fn(),
  });
  const env = { Path: bin };
  const common = { system, env, clock, cwd: bin, command: "absent", args: [] };
  expect(await readProgramVersion(common)).toBeUndefined();
  expect(await runTool("ssh", [], { env, timeoutMs: 100 }, system)).toBeUndefined();
  await expect(generateKey(bin, "key", system)).rejects.toMatchObject({ code: "ENOENT" });
  const address = { address: "192.0.2.1", port: 22 };
  const ended = new Promise((resolve) => {
    openLineToHub(
      { way: { user: "user", addresses: [address], folder: bin }, address, word: "hub-take" },
      "first",
      { opened: vi.fn(), ended: resolve },
      { signal, system },
    );
  });
  expect(await ended).toBe("no-program");
  expect(
    startCommand(
      {
        command: { kind: "command", command: "absent", args: [], env: {}, secretEnv: [] },
        env,
        folder: bin,
        server: "m",
        session: "s",
        log: vi.fn(),
        processes: { add: vi.fn(), remove: vi.fn() },
        output: vi.fn(),
        ended: vi.fn(),
      },
      system,
    ),
  ).toBeUndefined();
  expect(calls.execFile).not.toHaveBeenCalled();
  expect(calls.spawn).not.toHaveBeenCalled();
});

test("forge keeps an ordinary startup error private", async () => {
  const system = new Programs(true, {
    isFile: (file) => file.endsWith(".CMD"),
    checkExecute: vi.fn(),
    readLauncher: () => {
      throw new Error("private-value");
    },
  });
  const runner = new GhRunner({
    clock,
    environment: async () => ({ Path: bin, SystemRoot: root }),
    system,
    log: vi.fn(),
  });
  await expect(runner.program({ startedAt: clock.now(), signal })).rejects.toMatchObject({
    code: "forge_unavailable",
    message: expect.stringContaining("does not start"),
  });
  expect(calls.spawn).not.toHaveBeenCalled();
});

test("Git refuses an unsupported batch argument before the command can run", async () => {
  const system = new Programs(
    true,
    {
      isFile: (file) => file.endsWith(".BAT"),
      checkExecute: vi.fn(),
      readLauncher: () => undefined,
    },
    { jobs: jobsForStarts() },
  );
  const env = { Path: bin, ComSpec: cmd };
  output("git version 2.49.1");
  const run = gitRunner({ clock, environment: async () => env, system });
  await expect(
    run({
      cwd: bin,
      args: ["status", "100%"],
      startedAt: clock.now(),
      timeLimitMs: 5000,
      maxStdout: 100,
      overflow: "fail",
    }),
  ).rejects.toThrow(/batch file/);
  expect(calls.spawn).toHaveBeenCalledTimes(1);
});

test.each(["success", "failure", "too much stdout", "too much stderr"])(
  "a batch interpreter with spaces keeps its quoted first argument and output limit on %s",
  async (outcome) => {
    const env = { PATH: bin, SystemRoot: "C:\\My Windows" };
    const interpreter = env.SystemRoot + "\\System32\\cmd.exe";
    const jobs = jobsForStarts();
    const system = new Programs(
      true,
      {
        isFile: (path) => path === bin + "\\tool.BAT",
        checkExecute: vi.fn(),
        readLauncher: () => undefined,
      },
      { jobs },
    );
    const child = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      kill: vi.fn(),
    });
    calls.spawn.mockReturnValueOnce(child);
    const result = runTool("tool", ["two words"], { env, signal, timeoutMs: 1000 }, system);
    expect(calls.execFile).not.toHaveBeenCalled();
    expect(calls.spawn.mock.calls).toEqual([
      [
        interpreter,
        ["/d", "/s", "/c", '""D:\\Some Tools\\tool.BAT" "two words""'],
        {
          ...hidden,
          argv0: '"' + interpreter + '"',
          windowsVerbatimArguments: true,
          env: { ...env, LC_ALL: "C", NoDefaultCurrentDirectoryInExePath: "1" },
          timeout: 1000,
          maxBuffer: 1024 * 1024,
          killSignal: "SIGKILL",
          signal,
        },
      ],
    ]);
    child.stdout.end(outcome === "too much stdout" ? Buffer.alloc(1024 * 1024 + 1) : "answer");
    child.stderr.end(outcome === "too much stderr" ? Buffer.alloc(1024 * 1024 + 1) : "log");
    const code = outcome === "failure" ? 3 : 0;
    child.emit("close", code);
    if (outcome.startsWith("too much")) {
      expect(jobs.killed).toEqual([jobs.starts[0]!.jobs[1]]);
      expect(child.kill).not.toHaveBeenCalled();
      expect(await result).toMatchObject({ code: null });
    } else {
      expect(child.kill).not.toHaveBeenCalled();
      expect(await result).toEqual({ code, stdout: "answer", stderr: "log" });
    }
  },
);

test("a single hidden registry query supplies the agent, its npm runtime and ordinary tools", async () => {
  const shell = root + "\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
  const node = bin + "\\node.EXE";
  const git = bin + "\\git.EXE";
  const npm = "E:\\User Tools\\npm";
  const shim = npm + "\\codex.CMD";
  const source = [
    "@echo off",
    'if exist "%~dp0\\node.exe" (',
    '  "%~dp0\\node.exe" "%~dp0\\node_modules\\cli\\run.js" %*',
    ") else (",
    '  node "%~dp0\\node_modules\\cli\\run.js" %*',
    ")",
  ].join("\r\n");
  const system = new Programs(
    true,
    {
      isFile: (name) => [shell, node, git, shim].includes(name),
      checkExecute: vi.fn(),
      readLauncher: (name) => (name === shim ? source : undefined),
    },
    { jobs: jobsForStarts() },
  );
  const inherited = { systemRoot: root, Path: "D:\\old", AppData: "E:\\User Tools" };
  const read = environmentReader({ system, env: inherited });
  const environments = new AgentEnvironments({
    system,
    read,
    clock,
    log: vi.fn(),
    fallback: () => inherited,
  });
  calls.execFile.mockImplementationOnce((_file, _args, _options, done) =>
    done(null, JSON.stringify([{ kind: "String", value: bin }, null]), ""),
  );
  const env = await environments.get();
  expect(env).toEqual({ systemRoot: root, PATH: bin + ";D:\\old", AppData: inherited.AppData });
  expect(calls.execFile).toHaveBeenCalledExactlyOnceWith(
    shell,
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      expect.stringContaining("DoNotExpandEnvironmentNames"),
    ],
    {
      ...hidden,
      shell: false,
      env: inherited,
      timeout: 3000,
      killSignal: "SIGKILL",
      maxBuffer: 512 * 1024,
    },
    expect.any(Function),
  );
  const script = calls.execFile.mock.calls[0]![1][3] as string;
  expect(script).toContain("SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment");
  expect(script).toContain("CurrentUser) 'Environment'");
  expect(script).not.toContain(inherited.Path);
  const program = installedCodex(env, system)!;
  expect(program.command).toBe(shim);
  const args = [...program.args, "two words", "--option"];
  output("codex 1.2.3");
  expect(await readProgramVersion({ ...program, args, system, env, cwd: bin, clock })).toEqual([
    1, 2, 3,
  ]);
  output("git version 2.49.1");
  expect(
    await readProgramVersion({
      command: "git",
      args: [],
      system,
      env: await environments.get(),
      cwd: bin,
      clock,
    }),
  ).toEqual([2, 49, 1]);
  const options = { ...hidden, shell: false, env, cwd: bin, stdio: ["ignore", "pipe", "ignore"] };
  expect(calls.spawn.mock.calls).toEqual([
    [node, [npm + "\\node_modules\\cli\\run.js", ...args, "--version"], options],
    [git, ["--version"], options],
  ]);
  expect(calls.execFile).toHaveBeenCalledTimes(1);
});

test("all built-in checks run the discovered Windows executable before deciding it is outdated", async () => {
  const env = { Path: bin, PATHEXT: ".exe" };
  const system = new Programs(
    true,
    {
      isFile: (name) => name.startsWith(bin + "\\") && name.endsWith(".exe"),
      checkExecute: vi.fn(),
      readLauncher: vi.fn(),
    },
    { jobs: jobsForStarts() },
  );
  for (const adapter of agents) {
    output("v0.0.1");
    expect(await adapter.check({ env, system, signal, clean: plainText })).toMatchObject({
      state: "outdated",
      version: "0.0.1",
    });
  }
  const names = ["claude", "codex", "agy", "pi", "opencode", "copilot", "grok"];
  expect(calls.spawn.mock.calls).toHaveLength(names.length);
  expect(calls.spawn.mock.calls).toEqual(
    expect.arrayContaining(
      names.map((name) => [
        bin + "\\" + name + ".exe",
        ["--version"],
        {
          ...hidden,
          env,
          shell: false,
          cwd: expect.any(String),
          stdio: ["ignore", "pipe", "ignore"],
        },
      ]),
    ),
  );
});

test("a Windows file needs a readable version and the agent's own sign-in check", async () => {
  const claude = agents.find((adapter) => adapter.id === "claudecode")!;
  const system = new Programs(
    true,
    {
      isFile: (name) => name === bin + "\\claude.EXE",
      checkExecute: vi.fn(),
      readLauncher: vi.fn(),
    },
    { jobs: jobsForStarts() },
  );
  const check = (Path: string) => claude.check({ env: { Path }, system, clean: plainText, signal });
  expect(await check("")).toMatchObject({ state: "missing", version: null });
  expect(calls.spawn).not.toHaveBeenCalled();
  output("no version");
  expect(await check(bin)).toMatchObject({ state: "unknown", version: null });
  for (const loggedIn of [false, true]) {
    output("v3.0.0");
    output(JSON.stringify({ loggedIn }));
    expect(await check(bin)).toMatchObject({
      state: loggedIn ? "ready" : "signed-out",
      version: "3.0.0",
    });
    expect(calls.spawn.mock.calls.at(-1)?.[1]).toEqual(["auth", "status", "--json"]);
  }
});

describe.each(["launcher", "batch"])("Windows %s cleanup", (kind) => {
  function setup() {
    const jobs = new TestJobs();
    const clock = new TestClock();
    const system = new Programs(
      true,
      {
        isFile: (file) => file.endsWith(".CMD") || file === bin + "\\node.EXE",
        checkExecute: vi.fn(),
        readLauncher: () => (kind === "launcher" ? launcher : undefined),
      },
      { jobs, clock },
    );
    const env = { PATH: bin, SystemRoot: root };
    const processes = { add: vi.fn(), remove: vi.fn() };
    return { jobs, clock, system, env, processes };
  }

  test.each(["timeout", "abort", "overflow", "record"])(
    "hung Git settles after %s and releases its job even with inherited pipes",
    async (reason) => {
      const { jobs, clock, system, env, processes } = setup();
      const controller = new AbortController();
      const run = gitRunner({ clock, system, processes, environment: async () => env });
      let resolve!: () => void;
      const running = new Promise<void>((done) => (resolve = done));
      jobs.onResume = (pid) => {
        const start = jobs.starts.at(-1)!;
        if (pid === 100) {
          start.pipes[1]!.end("git version 2.49.1");
          jobs.exit(pid);
        } else {
          jobs.join(pid, 200);
          resolve();
        }
      };
      if (reason === "record")
        processes.add.mockImplementation(() => {
          resolve();
          throw new Error("cannot record");
        });
      const result = run({
        cwd: bin,
        args: ["fetch"],
        startedAt: clock.now(),
        timeLimitMs: 5000,
        maxStdout: 3,
        overflow: "fail",
        signal: controller.signal,
      });
      await running;
      const command = jobs.starts[1]!;
      const cancelled = new Error("cancelled");
      if (reason === "abort") controller.abort(cancelled);
      if (reason === "overflow") command.pipes[1]!.write("long");
      if (reason === "timeout") clock.advance(5000);
      expect(jobs.killed).toContain(command.jobs[1]);
      expect(jobs.jobs.get(1n)?.size).toBe(0);
      clock.advance(20);
      if (reason === "abort") await expect(result).rejects.toBe(cancelled);
      else
        await expect(result).rejects.toMatchObject({
          code: reason === "timeout" ? "timed_out" : reason === "overflow" ? "too_large" : "failed",
        });
      expect(processes.remove).toHaveBeenCalledTimes(1);
      expect(command.pipes.every((pipe) => !pipe || pipe.destroyed)).toBe(true);
      expect(clock.pending).toBe(0);
    },
  );

  test("an MCP server ignoring EOF gets one deadline and one removal", async () => {
    const { jobs, clock, system, env, processes } = setup();
    const ended = vi.fn();
    const child = startCommand(
      {
        command: { kind: "command", command: "tool", args: [], env: {}, secretEnv: [] },
        env,
        folder: bin,
        session: "s",
        server: "tool",
        log: vi.fn(),
        processes,
        output: vi.fn(),
        ended,
      },
      system,
    )!;
    await Promise.resolve();
    jobs.join(100, 200);
    expect(processes.add).toHaveBeenCalledTimes(1);
    const stopping = child.stop();
    expect(child.stop()).toBe(stopping);
    expect(child.input.writableEnded).toBe(true);
    clock.advance(1999);
    expect(jobs.killed).toEqual([]);
    clock.advance(1);
    expect(jobs.killed).toEqual([2n]);
    clock.advance(20);
    await stopping;
    expect(processes.remove).toHaveBeenCalledTimes(1);
    expect(ended).toHaveBeenCalledExactlyOnceWith(false);
    expect(jobs.jobs.get(1n)?.size).toBe(0);
    expect(clock.pending).toBe(0);
  });

  test("an exec deadline ends the job immediately", async () => {
    const { jobs, clock, system, env } = setup();
    const result = runTool("tool", [], { env, timeoutMs: 125 }, system);
    await Promise.resolve();
    jobs.join(100, 200);
    clock.advance(125);
    expect(jobs.killed).toEqual([2n]);
    clock.advance(20);
    await expect(result).resolves.toMatchObject({ code: null });
    expect(clock.pending).toBe(0);
  });
});

test.each([
  "\\\\server\\share",
  "//server/share",
  "\\\\?\\UNC\\server\\share",
  "//?/unc/server/share",
])("only a Windows command interpreter refuses %s", async (cwd) => {
  const env = { PATH: bin, SystemRoot: root };
  const system = new Programs(
    true,
    {
      isFile: (file) => file === cmd || file.endsWith(".CMD") || file.endsWith("node.EXE"),
      readLauncher: (file) => (file.endsWith("native.CMD") ? launcher : undefined),
      checkExecute: vi.fn(),
    },
    { jobs: jobsForStarts() },
  );
  expect(() => system.start(cmd, [], env, cwd)).toThrow(/local drive/);
  expect(system.start("native", [], env, cwd).command).toBe(bin + "\\node.EXE");
  expect(
    () =>
      new SetupProcess(
        {
          command: "run",
          args: [],
          env,
          cwd,
          clock,
          limitMs: 100,
          onText: vi.fn(),
          onEnd: vi.fn(),
        },
        system,
      ),
  ).toThrow(/local drive/);
  await expect(
    readProgramVersion({ command: "run", args: [], env, cwd, clock, system }),
  ).rejects.toThrow(/local drive/);
  expect(calls.pty).not.toHaveBeenCalled();
  expect(calls.spawn).not.toHaveBeenCalled();
});

test.each(["C:/Code", "\\\\?\\C:\\Code"])(
  "Windows Git keeps %s and every argument of a write",
  async (cwd) => {
    const env = { PATH: bin };
    const system = new Programs(
      true,
      {
        isFile: (file) => file.endsWith("git.EXE"),
        readLauncher: vi.fn(),
        checkExecute: vi.fn(),
      },
      { jobs: jobsForStarts() },
    );
    output("git version 2.49.1");
    output("done", 10);
    const run = gitRunner({ clock, environment: async () => env, system });
    const args = ["worktree", "add", "--end-of-options", cwd + "/two words", "topic"];
    await run({
      args,
      cwd,
      startedAt: clock.now(),
      timeLimitMs: 5000,
      maxStdout: 100,
      overflow: "fail",
    });
    const common = [...gitOptions, "-c", "core.longpaths=true"];
    expect(calls.spawn.mock.calls).toEqual([
      [bin + "\\git.EXE", [...common, "--version"], expect.objectContaining({ cwd: "/" })],
      [bin + "\\git.EXE", [...common, ...args], expect.objectContaining({ cwd })],
    ]);
  },
);
