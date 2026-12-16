import { setTimeout as delay } from "node:timers/promises";
import { describe, expect, test, vi } from "vite-plus/test";
import { begin, lastAgentText } from "./acp-server-support.ts";
import { claudeCodeId } from "./claude-code.ts";
import { suggestedPrompt } from "./fake-scripts.ts";
import {
  connect,
  entityData,
  known,
  start,
  startSession,
  states,
  timeline,
  turn,
  useSessionServers,
  waitForOpenRequests,
  waitForState,
} from "./test-session-server.ts";
import type { ProtocolClient } from "./test-support.ts";

vi.setConfig({ testTimeout: 60_000 });
useSessionServers();

const suggestionOf = async (client: ProtocolClient, session: string) =>
  (await entityData(client, "session", session)).suggestion;

async function waitForSuggestion(client: ProtocolClient, session: string, expected: string) {
  for (let tries = 0; tries < 200; tries++) {
    if ((await suggestionOf(client, session)) === expected) return;
    await delay(50);
  }
  throw new Error(`The suggestion of session ${session} never became ${expected}`);
}

const switchSuggestions = (client: ProtocolClient, on: boolean) =>
  client.client.call("settings.update", { promptSuggestions: on });

const sessionEvents = (client: ProtocolClient, session: string, from: number) =>
  client.events
    .slice(from)
    .flatMap((event) =>
      event.name === "directory.changed"
        ? event.data.entities.flatMap((entity) =>
            entity.kind === "session" && entity.id === session ? [entity.data] : [],
          )
        : [],
    );

describe("the server", () => {
  test("shows a turn's suggestion once the turn ends, and a new turn clears it", async () => {
    await start();
    const client = await connect();
    const session = await startSession(client);
    expect(await turn(client, session, "suggest")).toBe("done");
    expect(await suggestionOf(client, session)).toBe(suggestedPrompt);
    const from = client.events.length;
    expect(await turn(client, session, "suggest-symbols")).toBe("done");
    const seen = sessionEvents(client, session, from);
    expect(seen.map((data) => [data.state, data.suggestion])).toContainEqual([
      "working",
      undefined,
    ]);
    expect(seen.filter((data) => data.state === "working" && data.suggestion)).toEqual([]);
    expect(await suggestionOf(client, session)).toBeUndefined();
  });

  test("an empty suggestion withdraws the one before", async () => {
    await start();
    const client = await connect();
    const session = await startSession(client);
    expect(await turn(client, session, "suggest-withdraw")).toBe("done");
    expect(await suggestionOf(client, session)).toBeUndefined();
  });

  test("an approval in the turn clears its suggestion", async () => {
    await start();
    const client = await connect();
    const session = await startSession(client, "fake", undefined, "ask");
    await client.client.call("sessions.send", { session, text: "suggest-ask" });
    const [request] = await waitForOpenRequests(client, session);
    expect((await entityData(client, "session", session)).suggestion).toBeUndefined();
    const from = client.events.length;
    await client.client.call("sessions.answer", {
      session,
      request: request!.request,
      answer: { kind: "approval", choice: "once" },
    });
    await waitForState(client, session, "done", from);
    expect(await suggestionOf(client, session)).toBeUndefined();
  });

  test("switching the model clears the suggestion", async () => {
    await start();
    const client = await connect();
    const session = await startSession(client);
    expect(await turn(client, session, "suggest")).toBe("done");
    await client.client.call("sessions.setModel", {
      session,
      model: "fake-small",
      thinkingLevel: null,
    });
    expect(await suggestionOf(client, session)).toBeUndefined();
  });

  test("switching suggestions off withdraws the shown ones and shows no new ones", async () => {
    await start();
    const client = await connect();
    const session = await startSession(client);
    expect(await turn(client, session, "suggest")).toBe("done");
    await switchSuggestions(client, false);
    expect((await entityData(client, "settings", "machine")).promptSuggestions).toBe(false);
    expect(await suggestionOf(client, session)).toBeUndefined();
    expect(await turn(client, session, "suggest")).toBe("done");
    expect(await suggestionOf(client, session)).toBeUndefined();
  });
});

describe("Claude Code", () => {
  test("is asked for suggestions while the setting is on, and its suggestion after a turn is shown", async () => {
    await start();
    const client = await connect();
    const session = await startSession(client, claudeCodeId);
    for (const _ of [1, 2]) {
      expect(await turn(client, session, "suggest")).toBe("done");
      expect(lastAgentText(known(await timeline(client, session)))).toBe("Suggestions asked.");
      await waitForSuggestion(client, session, "Run the tests");
    }
    expect(states(client, session).at(-1)).toBe("done");
  });

  test("is not asked for suggestions while the setting is off", async () => {
    await start();
    const client = await connect();
    await switchSuggestions(client, false);
    const session = await startSession(client, claudeCodeId);
    expect(await turn(client, session, "suggest")).toBe("done");
    expect(lastAgentText(known(await timeline(client, session)))).toBe("Suggestions not asked.");
    expect(await suggestionOf(client, session)).toBeUndefined();
  });
});

describe("an ACP agent", () => {
  test("is offered suggestions while the setting is on, and the first text-only one is shown", async () => {
    await begin();
    const client = await connect();
    const session = await startSession(client, "acptest");
    expect(await turn(client, session, "suggest")).toBe("done");
    expect(lastAgentText(known(await timeline(client, session)))).toBe("suggestions offered");
    expect(await suggestionOf(client, session)).toBe("Run the tests");
    expect(await turn(client, session, "suggest later Fix the build")).toBe("done");
    await waitForSuggestion(client, session, "Fix the build");
  });

  test("is not offered suggestions while the setting is off", async () => {
    await begin();
    const client = await connect();
    await switchSuggestions(client, false);
    const session = await startSession(client, "acptest");
    expect(await turn(client, session, "suggest")).toBe("done");
    expect(lastAgentText(known(await timeline(client, session)))).toBe("suggestions not offered");
    expect(await suggestionOf(client, session)).toBeUndefined();
  });
});
