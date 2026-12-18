import type { Server } from "node:net";
import { duplexPair } from "node:stream";
import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { platformFor } from "../platform";
import { ask } from "./askpass-client";
import { AskpassServer, type Prompt } from "./askpass-server";
import { isAskpassPipe, pipePrefix } from "./askpass-protocol";
import { sshEnvironment } from "./command";
import { entry } from "./test-support";

const helper = "C:\\Program Files\\whaleshark-askpass.exe";
const advance = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

test.each([0, 3, 4])(
  "after %i name collisions the server owns a fresh pipe or fails closed",
  async (collisions) => {
    const names = new Set<string>();
    const platform = platformFor("win32", {
      file: () => true,
      async listen(_server, path) {
        expect(isAskpassPipe(path)).toBe(true);
        names.add(path);
        if (names.size <= collisions) throw Object.assign(new Error(), { code: "EADDRINUSE" });
      },
    });
    const server = new AskpassServer();
    expect(await server.listen("", "", helper, platform)).toBe(collisions < 4);
    expect(names.size).toBe(Math.min(collisions + 1, 4));
    server.attach({ show: vi.fn(), open: vi.fn() });
    expect(!!server.begin(entry, vi.fn(), vi.fn())).toBe(collisions < 4);
    server.close();
  },
);
test("missing helpers and other listen errors stop immediately", async () => {
  const listen = vi.fn(async () => {
    throw Object.assign(new Error(), { code: "EINVAL" });
  });
  const server = new AskpassServer();
  for (const program of ["relative.exe", "C:/file.cmd", helper]) {
    const platform = platformFor("win32", { file: () => program !== helper, listen });
    expect(await server.listen("", "", program, platform)).toBe(false);
  }
  expect(listen).not.toHaveBeenCalled();
  expect(
    await server.listen("", "", helper, platformFor("win32", { file: () => true, listen })),
  ).toBe(false);
  expect(listen).toHaveBeenCalledOnce();
});

test("quit while the pipe is opening cannot resurrect a listener", async () => {
  const server = new AskpassServer();
  let resume!: () => void;
  const opening = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const platform = platformFor("win32", { file: () => true, listen: () => opening });
  const pending = server.listen("", "", helper, platform);
  await advance();
  server.close();
  resume();
  expect(await pending).toBe(false);
  server.attach({ show: vi.fn(), open: vi.fn() });
  expect(server.begin(entry, vi.fn(), vi.fn())).toBeUndefined();
});

async function fixture() {
  let listener: Server;
  const platform = platformFor("win32", {
    file: () => true,
    async listen(server) {
      listener = server;
    },
  });
  const server = new AskpassServer();
  expect(await server.listen("", "", helper, platform)).toBe(true);
  const page = { show: vi.fn<(prompt: Prompt | null) => void>(), open: vi.fn() };
  server.attach(page);
  const cancel = vi.fn((_message: string) => attempt.end());
  const pause = vi.fn();
  const attempt = server.begin(entry, pause, cancel)!;
  const env = sshEnvironment({}, attempt.askpass, platform);
  const connect = vi.fn((path: string) => {
    expect(path).toBe(attempt.askpass.socket);
    const [helper, peer] = duplexPair();
    listener.emit("connection", peer);
    return helper;
  });
  const prompt = () => page.show.mock.calls.at(-1)![0]!;
  const reply = (text: string) => server.respond(page, "answer", entry.id, prompt().id, text);
  const request = (text: string, kind?: string) =>
    ask({ ...env, SSH_ASKPASS_PROMPT: kind }, [text], "win32", connect);
  return {
    server,
    attempt,
    page,
    connect,
    prompt,
    request,
    reply,
    cancel,
    pause,
    env,
    listener: listener!,
  };
}
test("only a local endpoint and a live token can ask", async () => {
  const { env, connect, attempt, page, server } = await fixture();
  const path = attempt.askpass.socket;
  expect(path.startsWith(pipePrefix)).toBe(true);
  for (const socket of [
    path + "a",
    path.slice(0, -1),
    path.toUpperCase(),
    "C:/file",
    path.replace(".", "remote"),
    path + "\n",
  ]) {
    expect(
      await ask({ ...env, WHALESHARK_ASKPASS_SOCKET: socket }, ["Password:"], "win32", connect),
    ).toBeUndefined();
  }
  expect(
    await ask({ ...env, WHALESHARK_ASKPASS_TOKEN: "a" }, ["Password:"], "win32", connect),
  ).toBeUndefined();
  expect(connect).not.toHaveBeenCalled();
  attempt.end();
  expect(await ask(env, ["Password:"], "win32", connect)).toBeUndefined();
  expect(page.show).not.toHaveBeenCalled();
  server.close();
});
test("questions are serial, with no token or answer on the page and at most eight prompts", async () => {
  const { request, reply, prompt, page, server, attempt, pause, cancel } = await fixture();
  const secret = randomBytes(30).toString("hex");
  const text = '-prompt & % " ^ trailing\\';
  const one = request(text),
    two = request("Confirm", "confirm");
  await advance();
  expect(prompt()).toMatchObject({ text, kind: "question" });
  expect(page.show).toHaveBeenCalledTimes(1);
  reply(secret);
  expect((await one) === secret).toBe(true);
  expect(prompt().kind).toBe("confirm");
  reply("");
  expect(await two).toBe("");
  expect(pause).toHaveBeenLastCalledWith(false);
  for (let i = 2; i < 8; i++) {
    const pending = request("password:");
    await advance();
    reply(secret);
    expect((await pending) === secret).toBe(true);
  }
  expect(await request("password:")).toBeUndefined();
  expect(cancel).toHaveBeenCalledWith(expect.stringContaining("too many"));
  const trace = JSON.stringify(page.show.mock.calls);
  expect(trace.includes(secret) || trace.includes(attempt.askpass.token)).toBe(false);
  server.close();
});
test.each(["close", "detach", "expire"] as const)("a pending prompt ends on %s", async (mode) => {
  const { request, server, cancel } = await fixture();
  const pending = request("Password:");
  await advance(599999);
  expect(cancel).not.toHaveBeenCalled();
  if (mode === "close") server.close();
  else if (mode === "detach") server.attach();
  else await advance(1);
  expect(await pending).toBeUndefined();
  expect(cancel).toHaveBeenCalledOnce();
  server.close();
});
test("host keys and browser questions use the same attempt", async () => {
  const { request, prompt, server, reply, page, attempt, cancel } = await fixture();
  for (const key of ["SHA256:" + "a".repeat(43), "MD5:" + "ab:".repeat(15) + "ab"]) {
    const pending = request(
      "The authenticity of host 'box' can't be established.\nED25519 key fingerprint is " +
        key +
        ".\nAre you sure you want to continue connecting (yes/no)? ",
    );
    await advance();
    expect(prompt()).toMatchObject({ kind: "host-key", fingerprint: key });
    reply("no");
    expect(prompt().kind).toBe("host-key");
    reply("yes");
    expect(await pending).toBe("yes");
  }
  const url = "https://login.tailscale.com/example";
  attempt.banner(url);
  server.respond(page, "open", entry.id, prompt().id);
  expect(page.open).toHaveBeenCalledWith(url);
  expect(await request("REMOTE HOST IDENTIFICATION HAS CHANGED")).toBeUndefined();
  expect(cancel).toHaveBeenCalledWith(expect.stringContaining("incomplete or ambiguous"));
  server.close();
});
test("the helper refuses invalid replies and expires without an answer", async () => {
  const { env, server } = await fixture();
  for (const reply of [
    "null\n",
    '{"answer":"a","other":true}\n',
    '{"answer":"a"}\nextra',
    "x".repeat(4096),
    JSON.stringify({ answer: "é".repeat(512) }) + "\n",
    JSON.stringify({ answer: "x".repeat(1023) }) + "\n",
    undefined,
  ]) {
    const [client, peer] = duplexPair();
    peer.resume();
    const pending = ask(env, ["question"], "win32", () => client);
    if (reply) peer.end(reply);
    else await advance(600000);
    expect(await pending).toBeUndefined();
    peer.destroy();
  }
  server.close();
});

test("only 32 clients can wait for a first line and only for five seconds", async () => {
  const { server, listener } = await fixture();
  const open = () => {
    const [client, peer] = duplexPair();
    listener.emit("connection", peer);
    return { client, peer };
  };
  const sockets = Array.from({ length: 32 }, open);
  const extra = open();
  expect(extra.peer.destroyed).toBe(true);
  await advance(4999);
  expect(sockets.every((s) => !s.peer.destroyed)).toBe(true);
  await advance(1);
  expect(sockets.every((s) => s.peer.destroyed)).toBe(true);
  const last = open();
  expect(last.peer.destroyed).toBe(false);
  server.close();
  expect(last.peer.destroyed).toBe(true);
  for (const socket of [...sockets, extra, last]) socket.client.destroy();
});

test("the encoded request and reply include their final line ends", async () => {
  const { server, request, reply, prompt, connect, attempt } = await fixture();
  const token = attempt.askpass.token;
  const overhead = Buffer.byteLength(JSON.stringify({ token, prompt: "" }) + "\n");
  const quoted = 8192 - 4096 - overhead;
  const text = '"'.repeat(quoted) + "a".repeat(4096 - quoted);
  const pending = request(text);
  await advance();
  expect(prompt().text).toBe(text);
  const answer = "\x01".repeat(612) + "a".repeat(410);
  expect(Buffer.byteLength(JSON.stringify({ answer }) + "\n")).toBe(4096);
  for (const invalid of [
    "x".repeat(1023),
    answer + "b",
    answer.replace("a", "\x02"),
    "x\n",
    "x\r",
    "\0",
  ]) {
    reply(invalid);
    expect(prompt().text).toBe(text);
  }
  reply(answer);
  expect((await pending) === answer).toBe(true);
  for (const invalid of [text.replace("a", '"'), "a".repeat(4097)]) {
    expect(await request(invalid)).toBeUndefined();
  }
  expect(connect).toHaveBeenCalledOnce();
  server.close();
});

test("only one helper argument is allowed", async () => {
  const { env, server } = await fixture();
  const connect = vi.fn(() => {
    throw new Error("unexpected connection");
  });
  for (const args of [[], ["Password:", "extra"]])
    expect(await ask(env, args, "win32", connect)).toBeUndefined();
  expect(connect).not.toHaveBeenCalled();
  server.close();
});

test("a non-UTF-8 request cannot ask a question", async () => {
  const { attempt, page, server, listener } = await fixture();
  const [client, peer] = duplexPair();
  listener.emit("connection", peer);
  const line = Buffer.from(JSON.stringify({ token: attempt.askpass.token, prompt: "!" }) + "\n");
  line[line.indexOf(33)] = 255;
  client.write(line);
  await advance();
  expect(page.show).not.toHaveBeenCalled();
  expect(peer.destroyed).toBe(true);
  client.destroy();
  server.close();
});

test("a prompt shows direction controls as text", async () => {
  const { request, prompt, reply, server } = await fixture();
  const pending = request("name\u202efile\u2066:");
  await advance();
  expect(prompt().text).toBe("name[U+202E]file[U+2066]:");
  reply("");
  expect(await pending).toBe("");
  server.close();
});
