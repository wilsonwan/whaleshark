import {
  encodeStreamControl,
  encodeFrame,
  encodeMessage,
  type Hello,
  preamble,
} from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import { Programs } from "./program.ts";
import { helloTimeoutMs } from "./connection.ts";
import { setupConnection as setup, setupHandlers } from "./test-connection.ts";
import { clientHello, ping } from "./test-support.ts";

describe("hello time limit", () => {
  test("a client that sends nothing gets bye with hello_timeout after 30 seconds", () => {
    const { clock, connection, sent, closes } = setup();
    expect(helloTimeoutMs).toBe(30_000);
    clock.advance(29_999);
    expect(connection.state).toBe("hello");
    expect(closes()).toBe(0);
    clock.advance(1);
    expect(sent.map((message) => message.type)).toEqual(["hello", "bye"]);
    expect(sent[1]).toMatchObject({ type: "bye", reason: "hello_timeout" });
    expect(connection.state).toBe("closed");
    expect(closes()).toBe(1);
  });

  test("a hello sent one byte at a time within the limit opens the connection", () => {
    const { clock, connection, sent } = setup();
    const bytes = Buffer.concat([preamble, encodeMessage(clientHello())]);
    for (const byte of bytes) {
      clock.advance(100);
      connection.receive(Uint8Array.of(byte));
    }
    expect(connection.state).toBe("open");
    expect(clock.pending).toBe(0);
    clock.advance(60_000);
    expect(sent.map((message) => message.type)).toEqual(["hello"]);
  });

  test("the limit counts from the connection, not from the last byte", () => {
    const { clock, connection, sent } = setup();
    const bytes = Buffer.concat([preamble, encodeMessage(clientHello())]);
    connection.receive(bytes.subarray(0, 20));
    clock.advance(30_000);
    expect(sent.at(-1)).toMatchObject({ type: "bye", reason: "hello_timeout" });
    connection.receive(bytes.subarray(20));
    expect(connection.state).toBe("closed");
  });

  test("a closed connection stops its timer", () => {
    const { clock, connection } = setup();
    connection.closed();
    expect(clock.pending).toBe(0);
  });
});

describe("messages", () => {
  test("only Windows offers shell selection and checks publish to all connected devices before replying", async () => {
    const files = new Set(["D:\\Tools\\powershell.exe"]);
    const system = new Programs(true, {
      isFile: (path) => files.has(path),
      checkExecute: () => {},
      readLauncher: () => undefined,
    });
    let folder = "D:\\Tools";
    const handlers = setupHandlers({
      environmentSystem: system,
      environment: async () => {
        if (!folder) throw new Error("offline");
        return { Path: folder };
      },
    });
    const desktop = setup({ handlers });
    const phone = setup({ handlers });
    const old = setup({ handlers });
    const native = setup();
    native.hello(["windows-shell"]);
    expect(native.connection.features.includes("windows-shell")).toBe(process.platform === "win32");
    native.connection.closed();
    for (const peer of [desktop, phone]) {
      peer.hello(["windows-shell"]);
      expect(peer.connection.features).toContain("windows-shell");
      peer.request(1, "directory.subscribe", {});
      expect(await peer.reply(1)).toMatchObject({
        result: {
          entities: expect.arrayContaining([
            expect.objectContaining({
              kind: "settings",
              data: expect.objectContaining({
                windowsShell: "auto",
                windowsShells: expect.objectContaining({ effective: "powershell" }),
              }),
            }),
          ]),
        },
      });
    }
    old.hello();
    old.request(1, "settings.update", { windowsShell: "auto" });
    expect(await old.reply(1)).toHaveProperty("error");
    folder = "D:\\Installed";
    files.add(folder + "\\pwsh.exe");
    desktop.request(2, "settings.checkWindowsShells", {});
    expect(await desktop.reply(2)).toMatchObject({ result: {} });
    expect(phone.sent.at(-1)).toMatchObject({
      name: "directory.changed",
      data: {
        entities: [{ data: { windowsShells: { pwsh: folder + "\\pwsh.exe", effective: "pwsh" } } }],
      },
    });
    phone.request(2, "settings.update", { windowsShell: "pwsh" });
    expect(await phone.reply(2)).toMatchObject({ result: {} });
    files.clear();
    desktop.request(3, "settings.update", { windowsShell: "pwsh" });
    expect(await desktop.reply(3)).toHaveProperty("error");
    expect(phone.sent.at(-1)).toMatchObject({
      data: { entities: [{ data: { windowsShell: "pwsh", windowsShells: { effective: null } } }] },
    });
    files.add(folder + "\\pwsh.exe");
    desktop.request(4, "settings.checkWindowsShells", {});
    await desktop.reply(4);
    const last = phone.sent.at(-1);
    folder = "";
    desktop.request(5, "settings.checkWindowsShells", {});
    expect(await desktop.reply(5)).toHaveProperty("error");
    expect(phone.sent.at(-1)).toBe(last);
    old.request(2, "settings.update", { keepAwake: false });
    expect(await old.reply(2)).toMatchObject({ result: {} });
    expect(phone.sent.at(-1)).toMatchObject({
      data: {
        entities: [{ data: { windowsShell: "pwsh", windowsShells: { effective: "pwsh" } } }],
      },
    });
    for (const peer of [desktop, phone, old]) peer.connection.closed();
  });

  test("desktop features follow the platform even when session moves are unavailable", () => {
    const [hello] = setup().sent;
    if (hello?.type !== "hello") throw new Error("Expected hello");
    expect(hello.features).not.toContain("session-move");
    expect(hello.features).not.toContain("session-move-history");
    expect(hello.features).not.toContain("session-move-proposals");
    for (const feature of ["agent-desktops", "desktop-control", "desktop-paste"])
      expect(hello.features.includes(feature)).toBe(process.platform === "linux");
  });

  test.each([true, false])(
    "worktree setup follows the host's saved command support (%s)",
    (offered) => {
      const handlers = setupHandlers();
      handlers.offersFolderCommands = () => offered;
      const [hello] = setup({ handlers }).sent;
      if (hello?.type !== "hello") throw new Error("Expected hello");
      expect(hello.features.includes("folder-commands")).toBe(offered);
      expect(hello.features.includes("worktree-setup")).toBe(offered);
      expect(hello.features.includes("worktree-setup-wait")).toBe(offered);
      expect(hello.features.includes("worktree-archive-command")).toBe(offered);
    },
  );

  test("the hello says what the clock of the server says", () => {
    const before = Date.now();
    const [hello] = setup().sent;
    expect(hello).toMatchObject({ type: "hello", now: expect.any(Number) });
    const { now } = hello as Hello;
    expect(now).toBeGreaterThanOrEqual(before);
    expect(now).toBeLessThanOrEqual(Date.now());
  });

  test("ping gets an empty result, and replies carry the request's id", () => {
    const { connection, sent } = setup();
    connection.receive(Buffer.concat([preamble, encodeMessage(clientHello()), ping(7), ping(3)]));
    expect(sent.slice(1)).toEqual([
      { type: "reply", id: 7, result: {} },
      { type: "reply", id: 3, result: {} },
    ]);
  });

  test("an incompatible hello gets bye with incompatible and one log line with the peer", () => {
    const { connection, sent, logs } = setup();
    connection.receive(Buffer.concat([preamble, encodeMessage(clientHello(2))]));
    expect(sent.at(-1)).toMatchObject({ type: "bye", reason: "incompatible" });
    expect(logs).toEqual([
      'Closed a connection (incompatible): this server speaks protocol 1; the client is "test-client" version "1.0.0" on protocol 2',
    ]);
  });

  test("log lines escape every character of the peer's app outside printable ASCII", () => {
    const { connection, logs } = setup();
    const name = 'evil\nForged\u2028line\u2029\u007f\u0085\u009f\u0000"q"';
    const hello = { ...clientHello(), app: { name, version: "1\r2" } };
    connection.receive(Buffer.concat([preamble, encodeMessage(hello), encodeMessage(hello)]));
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatch(/^[\x20-\x7e]*$/);
    expect(logs[0]).toContain(
      '"evil\\u000aForged\\u2028line\\u2029\\u007f\\u0085\\u009f\\u0000\\"q\\"" version "1\\u000d2"',
    );
  });

  test("an unknown method's reply quotes at most 64 characters of its name", () => {
    const { connection, sent } = setup();
    const method = `${"x".repeat(1000)}\n`;
    connection.receive(
      Buffer.concat([
        preamble,
        encodeMessage(clientHello()),
        encodeMessage({ type: "request", id: 1, method }),
      ]),
    );
    expect(sent.at(-1)).toEqual({
      type: "reply",
      id: 1,
      error: {
        code: "unknown_method",
        message: `The server has no method called "${"x".repeat(64)}"...`,
      },
    });
  });

  test("a failure to write ends only this connection, with one log line and no exception", () => {
    let fail = false;
    const { connection, logs, closes } = setup({ failWrites: () => fail });
    connection.receive(Buffer.concat([preamble, encodeMessage(clientHello())]));
    fail = true;
    expect(() => connection.receive(ping(1))).not.toThrow();
    expect(connection.state).toBe("closed");
    expect(closes()).toBe(1);
    expect(logs).toEqual([
      'Closed a connection: writing to the client failed; the client is "test-client" version "1.0.0" on protocol 1',
    ]);
    expect(() => connection.receive(ping(2))).not.toThrow();
  });

  test("a message of an unknown type before the hello is ignored", () => {
    const { connection, sent } = setup();
    connection.receive(
      Buffer.concat([
        preamble,
        encodeFrame(0x01, new TextEncoder().encode('{"type":"something-new"}')),
        encodeMessage(clientHello()),
        ping(1),
      ]),
    );
    expect(connection.state).toBe("open");
    expect(sent.at(-1)).toEqual({ type: "reply", id: 1, result: {} });
  });

  test("a bye from the client closes the connection without an answer", () => {
    const { connection, sent, closes } = setup();
    connection.receive(Buffer.concat([preamble, encodeMessage(clientHello())]));
    connection.receive(encodeMessage({ type: "bye", reason: "done", message: "Bye" }));
    expect(sent.map((message) => message.type)).toEqual(["hello"]);
    expect(closes()).toBe(1);
  });

  test("stopping sends bye with stopping only to a client that has had its hello and can take it", () => {
    const open = setup();
    open.connection.receive(Buffer.concat([preamble, encodeMessage(clientHello())]));
    open.connection.stop(true);
    expect(open.sent.at(-1)).toMatchObject({ type: "bye", reason: "stopping" });

    const full = setup();
    full.connection.receive(Buffer.concat([preamble, encodeMessage(clientHello())]));
    full.connection.stop(false);
    expect(full.sent.map((message) => message.type)).toEqual(["hello"]);

    const waiting = setup();
    waiting.connection.stop(true);
    expect(waiting.sent.map((message) => message.type)).toEqual(["hello"]);
    expect(waiting.clock.pending).toBe(0);
  });
});

test("before agreement and after an older hello, stream frames end only that connection", () => {
  for (const greeting of [[], [encodeMessage(clientHello())]]) {
    const { connection, sent, logs } = setup();
    const open = encodeStreamControl({ type: "open", stream: 1, port: 1, session: "private" });
    connection.receive(Buffer.concat([preamble, ...greeting, open, ping(1)]));
    expect(sent.map((m) => m.type)).toEqual(["hello", "bye"]);
    expect(sent[1]).toMatchObject({ reason: "protocol_error" });
    expect(logs).toEqual(["Closed a connection (protocol_error): invalid stream frame"]);
  }
});
