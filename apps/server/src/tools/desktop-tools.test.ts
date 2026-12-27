import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { agentDesktopsFeature, type PermissionMode } from "@whaleshark/protocol";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { findProgram, pathFolders } from "../agent-program.ts";
import * as host from "../devices/desktop-host.ts";
import { DesktopInstall } from "../devices/desktop-install.ts";
import { encodeJpeg } from "../devices/jpeg.ts";
import * as rfb from "../devices/rfb.ts";
import { temporaryFolder } from "../test-support.ts";
import { ToolCalls } from "./calls.ts";
import { firstTools } from "./first-tools.ts";
import { catalogueOf, findMatches } from "./find-tools.ts";
import { tick } from "./test-secrets.ts";
import { setup } from "./test-session-tools.ts";

test("only Linux with agent desktops offers the tools for discovery and full listings", () => {
  const features = [agentDesktopsFeature];
  const names = (platform: NodeJS.Platform, flags: string[]) =>
    firstTools(flags, platform).filter((t) => t.name.startsWith("desktop_"));
  for (const platform of ["win32", "darwin"] as const)
    expect(names(platform, features)).toEqual([]);
  expect(names("linux", [])).toEqual([]);
  const tools = names("linux", features);
  const catalogue = catalogueOf(tools);
  const all = ["look", "press", "type", "key", "scroll", "drag", "open"].map((n) => "desktop_" + n);
  expect(tools.map((t) => t.name)).toEqual(all);
  expect(findMatches("desktop", firstTools(features, "linux")).names).toEqual(
    expect.arrayContaining(all),
  );
  expect(catalogue.preAllowed).toEqual(["find_tools", "desktop_look"]);
  expect(catalogue.asksPerson).toEqual(all.slice(1));
  for (const entry of tools) expect(entry.description).toContain("its own Linux desktop");
});

async function session(mode: PermissionMode = "full-access") {
  const { path: dataDir, remove } = await temporaryFolder();
  const h = setup({ dataDir, mode });
  const desktops = h.optionsForTools.devices!().desktops!;
  onTestFinished(async () => {
    await desktops.close();
    vi.restoreAllMocks();
    await remove();
  });
  h.sessions.send({ session: h.caller, text: "Start" });
  await tick();
  const directory = join(dataDir, "cua-driver", "0.86.0", process.arch);
  const program = join(directory, "cua-driver");
  const answer = (choice: string) =>
    h.sessions.answer({
      session: h.caller,
      request: h.data(h.caller).request!.id,
      answer: { kind: "approval", choice },
    });
  return { ...h, dataDir, desktops, directory, program, answer };
}

async function fake(mode: PermissionMode = "full-access", installed = true) {
  const h = await session(mode);
  const { dataDir, program, directory } = h;
  vi.spyOn(host, "desktopSetup").mockReturnValue(undefined);
  vi.spyOn(host, "launchDesktop").mockResolvedValue({
    socket: join(dataDir, "rfb"),
    env: { DISPLAY: ":155", DBUS_SESSION_BUS_ADDRESS: "unix:path=private" },
    close: async () => {},
    keepClipboard: () => {},
  });
  const log = join(dataDir, "calls");
  writeFileSync(log, "");
  const calls = () =>
    readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { name: string; pid: number });
  if (installed) {
    mkdirSync(directory, { recursive: true });
    vi.spyOn(rfb, "desktopPhoto").mockResolvedValue({
      width: 4,
      height: 3,
      pixels: Buffer.alloc(48),
    });
    writeFileSync(
      program,
      `#!${process.execPath}
const net=require("node:net"),fs=require("node:fs");
const log=value=>fs.appendFileSync("calls",JSON.stringify(value)+"\\n");
log({name:"serve",argv:process.argv.slice(2),env:process.env,pid:process.pid});
net.createServer(socket=>{
  let line="";
  socket.on("data",chunk=>{
    line+=chunk;
    if(!line.includes("\\n"))return;
    const call=JSON.parse(line);
    log(call);
    const {name,args}=call;
    let result={content:[]};
    if(name==="list_windows")result={content:[{type:"text",text:"Editor"}],structuredContent:{windows:[1,2,3,4].map(pid=>({pid,window_id:pid}))}};
    if(name==="get_window_state")result.content=[{type:"text",text:"Save"+"🐋".repeat(10000)}];
    if(args.text==="fail")result={isError:true,content:[{type:"text",text:"No focus"}]};
    if(args.text==="huge")return socket.end("a".repeat(530000));
    socket.end(JSON.stringify({ok:true,result})+"\\n");
  });
}).listen(process.argv.at(-1));
`,
      { mode: 0o700 },
    );
  }
  return { ...h, calls };
}

const linux = test.skipIf(process.platform !== "linux");

linux("the person can decline installation even in full access", async () => {
  const h = await fake("full-access", false);
  const waiting = h.call("desktop_look", {});
  await vi.waitFor(() => expect(h.data(h.caller).request).toBeTruthy());
  expect(h.sessions.fetch({ session: h.caller }).items.at(-1)).toMatchObject({
    details: { title: "Install cua-driver 0.86.0?" },
  });
  expect(h.desktops.installing).toBe(true);
  h.answer("later");
  expect(await waiting).toMatchObject({ error: expect.stringContaining("declined") });
  expect(h.calls()).toEqual([]);
  expect(h.desktops.installing).toBe(false);
  expect(h.desktops.rows()).toEqual([]);
});

linux("stopping a desktop withdraws its question and lets a waiting session ask", async () => {
  const h = await fake("full-access", false);
  const other = await h.running();
  const first = h.call("desktop_look", {});
  await vi.waitFor(() => expect(h.data(h.caller).request).toBeTruthy());
  const next = h.call("desktop_look", {}, other);
  await vi.waitFor(() => expect(h.desktops.rows()).toHaveLength(2));
  await h.desktops.stop(h.desktops.rows().find((row) => row.session === h.caller)!.id);
  expect(h.data(h.caller).request).toBeNull();
  await vi.waitFor(() => expect(h.data(other).request).toBeTruthy());
  h.sessions.answer({
    session: other,
    request: h.data(other).request!.id,
    answer: { kind: "approval", choice: "later" },
  });
  expect(await first).toHaveProperty("error");
  expect(await next).toMatchObject({ error: expect.stringContaining("declined") });
  expect(h.desktops.rows()).toEqual([]);
});

linux("declining the driver keeps a desktop already opened by the person", async () => {
  const h = await fake("full-access", false);
  const id = await h.desktops.start(h.caller);
  const waiting = h.call("desktop_look", {});
  await vi.waitFor(() => expect(h.data(h.caller).request).toBeTruthy());
  h.answer("later");
  await waiting;
  expect(h.desktops.rows().map((row) => row.id)).toEqual([id]);
});

linux(
  "missing packages and the host's installation command reach the agent before downloading",
  async () => {
    const h = await fake("full-access", false);
    vi.mocked(host.desktopSetup).mockReturnValue({
      missing: ["openbox", "dbus-daemon"],
      command: "sudo apt install openbox dbus-daemon",
    });
    expect(await h.call("desktop_look", {})).toEqual({
      error:
        "failed: The desktop needs openbox, dbus-daemon. Run sudo apt install openbox dbus-daemon",
    });
  },
);

linux(
  "one isolated driver serves pictures, bounded details and every input, then restarts after a crash",
  async () => {
    const h = await fake();
    const [plain, details] = await Promise.all([
      h.call("desktop_look", {}),
      h.call("desktop_look", { details: true }),
    ]);
    expect(plain).toMatchObject({
      picture: encodeJpeg({ width: 4, height: 3, pixels: Buffer.alloc(48) }, 70).toString("base64"),
      text: expect.stringContaining("4 × 3"),
    });
    expect(details).toMatchObject({ text: expect.stringMatching(/Editor.*Save/s) });
    const start = h.calls()[0]!;
    expect(start).toMatchObject({
      name: "serve",
      argv: ["serve", "--embedded", "--no-overlay", "--socket", join(h.dataDir, "cua.sock")],
      env: {
        DISPLAY: ":155",
        DBUS_SESSION_BUS_ADDRESS: "unix:path=private",
        CUA_DRIVER_RS_UPDATE_CHECK: "0",
        DO_NOT_TRACK: "1",
        CUA_TELEMETRY_ENABLED: "false",
      },
    });
    expect(start).not.toHaveProperty("env.PATH");
    expect(h.calls().filter((c) => c.name === "get_window_state")).toHaveLength(3);
    for (const [name, method, input] of [
      ["press", "click", { x: 1, y: 2 }],
      ["type", "type_text", { text: "你好" }],
      ["key", "press_key", { key: "s", modifiers: ["ctrl"] }],
      ["scroll", "scroll", { direction: "up", x: 1, y: 2 }],
      ["drag", "drag", { from_x: 1, from_y: 2, to_x: 3, to_y: 0 }],
      ["open", "launch_app", { name: "editor", additional_arguments: ["test file"] }],
    ] as const) {
      expect(await h.call("desktop_" + name, input)).toHaveProperty("text");
      expect(h.calls().at(-1)).toEqual({
        method: "call",
        name: method,
        args: name === "open" ? input : { ...input, scope: "desktop", delivery_mode: "foreground" },
      });
    }
    expect(await h.call("desktop_type", { text: "fail" })).toEqual({ error: "failed: No focus" });
    expect(await h.call("desktop_type", { text: "huge" })).toMatchObject({
      error: expect.stringContaining("too large"),
    });
    expect(h.calls().filter((c) => c.name === "serve")).toHaveLength(1);
    process.kill(start.pid, "SIGKILL");
    await vi.waitFor(() => expect(() => process.kill(start.pid, 0)).toThrow());
    expect(await h.call("desktop_look", {})).toHaveProperty("picture");
    const next = h.calls().filter((c) => c.name === "serve");
    expect(next).toHaveLength(2);
    await h.desktops.stop(h.desktops.rows()[0]!.id);
    await vi.waitFor(() => expect(() => process.kill(next[1]!.pid, 0)).toThrow());
  },
);

linux.each(["ask", "accept-edits"] as const)(
  "%s asks for a command or a changing tool and looks for free",
  async (mode) => {
    const h = await fake(mode);
    expect(await h.call("desktop_look", {})).toHaveProperty("picture");
    const input = { name: "editor", additional_arguments: ["a file"] };
    const waiting = h.call("desktop_open", input);
    await tick();
    expect(h.sessions.fetch({ session: h.caller }).items.at(-1)).toMatchObject({
      details: { subject: { kind: "command", command: "editor 'a file'" } },
    });
    h.answer("deny");
    expect(await waiting).toMatchObject({ error: expect.stringContaining("not_allowed") });
    expect(h.calls().some((c) => c.name === "launch_app")).toBe(false);
    const acting = h.call("desktop_press", { x: 2, y: 2 });
    await tick();
    expect(h.sessions.fetch({ session: h.caller }).items.at(-1)).toMatchObject({
      details: { subject: { kind: "tool", name: "desktop_press" } },
    });
    h.answer("allow");
    expect(await acting).toHaveProperty("text");
    h.sessions.conversation().modes.narrow("test", mode, "Unavailable");
    expect(await h.call("desktop_open", input)).toMatchObject({
      error: expect.stringContaining("not_allowed"),
    });
  },
);

linux("a read-only mode cannot open a program or send input", async () => {
  const h = await fake();
  const conversation = h.optionsForTools.conversation!();
  const current = conversation.session(h.caller);
  vi.spyOn(conversation, "session").mockReturnValue({
    ...current,
    mode: "read-only" as PermissionMode,
  });
  const calls = new ToolCalls({
    ...h.optionsForTools,
    conversation: () => conversation,
    log: () => {},
  });
  const call = (name: string, args: object) =>
    calls.call(h.grant(h.caller), {
      name,
      args,
      signal: new AbortController().signal,
      load: () => {},
    });
  const open = await call("desktop_open", { name: "editor" });
  expect(open).toMatchObject({ error: expect.stringContaining("not_allowed") });
  expect(await call("desktop_type", { text: "hello" })).toMatchObject({
    error: expect.stringContaining("not_allowed"),
  });
  expect(h.calls()).toEqual([]);
});

linux("picture pixels map back to the full display and stop at its edges", async () => {
  const h = await fake("auto");
  expect(await h.call("desktop_press", { x: 0, y: 0 })).toMatchObject({
    error: expect.stringContaining("desktop_look"),
  });
  const bands = (width: number, height: number) => {
    const pixels = Buffer.alloc(width * height * 4);
    pixels.fill(Buffer.of(255, 0, 0, 0), 0, pixels.length / 2);
    pixels.fill(Buffer.of(0, 0, 255, 0), pixels.length / 2);
    return { width, height, pixels };
  };
  const picture = encodeJpeg(bands(1440, 810), 70).toString("base64");
  for (const [logical, scale] of [
    [1920, 1],
    [2560, 1],
    [3840, 1],
    [1920, 2],
  ] as const) {
    const width = logical * scale,
      height = (width * 9) / 16;
    vi.mocked(rfb.desktopPhoto).mockResolvedValue(bands(width, height));
    expect(await h.call("desktop_look", {})).toMatchObject({
      picture,
      text: expect.stringContaining("1440 × 810"),
    });
    expect(
      await h.call("desktop_drag", { from_x: 0, from_y: 0, to_x: 1439, to_y: 809 }),
    ).toHaveProperty("text");
    expect(h.calls().at(-1)).toMatchObject({
      args: { from_x: 0, from_y: 0, to_x: width - 1, to_y: height - 1 },
    });
    expect(await h.call("desktop_scroll", { x: 2, y: 810, direction: "up" })).toMatchObject({
      error: expect.stringContaining("inside"),
    });
  }
  const pid = h.calls()[0]!.pid;
  await h.desktops.close();
  expect(() => process.kill(pid, 0)).toThrow();
});

const real = findProgram("cua-driver", pathFolders(process.env.PATH));
test.skipIf(process.platform !== "linux" || !real || !!host.desktopSetup())(
  "the real driver looks at a TigerVNC desktop and sends a click",
  async () => {
    const h = await session();
    vi.spyOn(DesktopInstall.prototype, "program").mockResolvedValue(real!);
    expect(await h.call("desktop_look", { details: true })).toMatchObject({
      picture: expect.stringMatching(/^\/9j/),
      text: expect.stringContaining("1440 × 810"),
    });
    expect(await h.call("desktop_press", { x: 10, y: 10 })).toHaveProperty("text");
    if (findProgram("xmessage", pathFolders(process.env.PATH))) {
      expect(
        await h.call("desktop_open", { name: "xmessage", additional_arguments: ["Desktop test"] }),
      ).toHaveProperty("text");
      expect(await h.call("desktop_look", { details: true })).toMatchObject({
        text: expect.stringMatching(/xmessage/i),
      });
    }
  },
);
