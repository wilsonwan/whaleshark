import { expect, test } from "vite-plus/test";
import type { BrowserReadParams, BrowserReadResult } from "@whaleshark/protocol";
import {
  connect,
  known,
  refusal,
  socketPath,
  start,
  startSession,
  stop,
  timeline,
  turn,
  useSessionServers,
  waitForOpenRequests,
  waitForState,
} from "../test-session-server.ts";
import { connectProtocolClient } from "../test-support.ts";

useSessionServers();

test("a fake agent reads through the announcing desktop only while the session is shared", async () => {
  const server = await start();
  const owner = await connect();
  const session = await startSession(owner, "fake", undefined, "full-access");
  const generation = "abc5".repeat(8);
  const params = { session, generation, shared: true };
  const calls: BrowserReadParams[] = [];
  const page: BrowserReadResult = {
    part: "text",
    url: "http://127.0.0.1/",
    title: "Local preview",
    text: "🐋".repeat(2000),
    next: 2000,
    truncated: true,
  };
  const desktop = await connectProtocolClient(socketPath, async (request) => {
    calls.push(request);
    return page;
  });
  const other = await connectProtocolClient(socketPath, async () => {
    throw new Error("Wrong desktop");
  });
  try {
    const read = async () => {
      expect(await turn(owner, session, "tools-browser")).toBe("done");
      const answers = known(await timeline(owner, session)).flatMap((item) =>
        item.kind === "agent" ? [item.text] : [],
      );
      return answers.at(-1);
    };
    expect(await refusal(owner.client.call("browser.announce", params))).toMatchObject({
      code: "unsupported",
    });
    expect(await read()).toContain("browser_not_shared");
    expect(await desktop.client.call("browser.announce", params)).toEqual({});
    expect(await refusal(other.client.call("browser.announce", params))).toMatchObject({
      code: "conflict",
    });
    await other.client.call("browser.announce", { ...params, shared: false });
    expect(await read()).toBe("result: " + JSON.stringify(page));
    await desktop.client.call("browser.announce", { ...params, shared: false });
    expect(await read()).toContain("browser_not_shared");
    expect(calls).toEqual([{ session, generation, part: "text", from: 0 }]);
    const notices = known(await timeline(owner, session)).flatMap((item) =>
      item.kind === "notice" ? [item.text] : [],
    );
    expect(notices).toEqual([
      "Shared the browser with the agent for reading.",
      "Stopped sharing the browser with the agent.",
    ]);
    expect(server.stderr()).not.toContain(generation);
    expect(server.stderr()).not.toContain(page.title);
    expect(server.stderr()).not.toContain(page.text);
  } finally {
    desktop.close();
    other.close();
    await stop(server);
  }
}, 60_000);

test("a second turn redacts a supplied secret and withholds its partial suffix", async () => {
  const server = await start();
  const owner = await connect();
  const session = await startSession(owner);
  const value = "local-answer-641";
  const from = owner.events.length;
  await owner.client.call("sessions.send", { session, text: "tools-secret" });
  const [request] = await waitForOpenRequests(owner, session);
  await owner.client.call("sessions.answer", {
    session,
    request: request!.request,
    answer: { kind: "secret", value },
  });
  await waitForState(owner, session, "done", from);
  const text = value + "🐋local-";
  const desktop = await connectProtocolClient(socketPath, async () => ({
    part: "text",
    title: value,
    url: "http://127.0.0.1/" + value,
    text,
    next: Array.from(text).length,
    truncated: true,
  }));
  try {
    await desktop.client.call("browser.announce", {
      session,
      generation: "c".repeat(32),
      shared: true,
    });
    expect(await turn(owner, session, "tools-browser")).toBe("done");
    const answer = known(await timeline(owner, session)).findLast((item) => item.kind === "agent");
    expect(answer).toMatchObject({
      text:
        "result: " +
        JSON.stringify({
          part: "text",
          url: "http://127.0.0.1/[secret]",
          title: "[secret]",
          text: "[secret]🐋",
          next: value.length + 1,
          truncated: true,
        }),
    });
    expect(server.stderr().includes(value)).toBe(false);
  } finally {
    desktop.close();
    await stop(server);
  }
}, 60_000);
