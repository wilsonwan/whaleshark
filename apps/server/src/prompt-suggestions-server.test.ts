import { setTimeout as delay } from "node:timers/promises";
import { beforeAll, describe, expect, test, vi } from "vite-plus/test";
import { begin, lastAgentText } from "./acp-server-support.ts";
import { claudeCodeId } from "./claude-code.ts";
import { suggestedPrompt } from "./fake-scripts.ts";
import {
  addProject,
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

describe("the server, with the fake and Claude Code", () => {
  useSessionServers("all");

  let project: string;

  beforeAll(async () => {
    await start();
    project = await addProject(await connect());
  });

  test("shows a turn's suggestion once the turn ends, a new turn clears it, and an empty suggestion withdraws the one before", async () => {
    const client = await connect();
    const session = await startSession(client, "fake", project);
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
    expect(await turn(client, session, "suggest-withdraw")).toBe("done");
    expect(await suggestionOf(client, session)).toBeUndefined();
  });

  test("an approval in the turn clears its suggestion, and so does switching the model", async () => {
    const client = await connect();
    const asking = await startSession(client, "fake", project, "ask");
    await client.client.call("sessions.send", { session: asking, text: "suggest-ask" });
    const [request] = await waitForOpenRequests(client, asking);
    expect(await suggestionOf(client, asking)).toBeUndefined();
    const from = client.events.length;
    await client.client.call("sessions.answer", {
      session: asking,
      request: request!.request,
      answer: { kind: "approval", choice: "once" },
    });
    await waitForState(client, asking, "done", from);
    expect(await suggestionOf(client, asking)).toBeUndefined();

    const switching = await startSession(client, "fake", project);
    expect(await turn(client, switching, "suggest")).toBe("done");
    expect(await suggestionOf(client, switching)).toBe(suggestedPrompt);
    await client.client.call("sessions.setModel", {
      session: switching,
      model: "fake-small",
      thinkingLevel: null,
    });
    expect(await suggestionOf(client, switching)).toBeUndefined();
  });

  test("Claude Code is asked for suggestions while the setting is on, and its suggestion after a turn is shown", async () => {
    const client = await connect();
    const session = await startSession(client, claudeCodeId, project);
    for (const _ of [1, 2]) {
      expect(await turn(client, session, "suggest")).toBe("done");
      expect(lastAgentText(known(await timeline(client, session)))).toBe("Suggestions asked.");
      await waitForSuggestion(client, session, "Run the tests");
    }
    expect(states(client, session).at(-1)).toBe("done");
  });

  test("switching suggestions off withdraws the shown ones and shows no new ones, and Claude Code is no longer asked", async () => {
    const client = await connect();
    const session = await startSession(client, "fake", project);
    expect(await turn(client, session, "suggest")).toBe("done");
    await switchSuggestions(client, false);
    expect((await entityData(client, "settings", "machine")).promptSuggestions).toBe(false);
    expect(await suggestionOf(client, session)).toBeUndefined();
    expect(await turn(client, session, "suggest")).toBe("done");
    expect(await suggestionOf(client, session)).toBeUndefined();

    const claude = await startSession(client, claudeCodeId, project);
    expect(await turn(client, claude, "suggest")).toBe("done");
    expect(lastAgentText(known(await timeline(client, claude)))).toBe("Suggestions not asked.");
    expect(await suggestionOf(client, claude)).toBeUndefined();
  });
});

describe("an ACP agent", () => {
  useSessionServers();

  test("is offered suggestions while the setting is on, and the first text-only one is shown, and is not offered them while it is off", async () => {
    await begin();
    const client = await connect();
    const project = await addProject(client);
    const session = await startSession(client, "acptest", project);
    expect(await turn(client, session, "suggest")).toBe("done");
    expect(lastAgentText(known(await timeline(client, session)))).toBe("suggestions offered");
    expect(await suggestionOf(client, session)).toBe("Run the tests");
    expect(await turn(client, session, "suggest later Fix the build")).toBe("done");
    await waitForSuggestion(client, session, "Fix the build");

    await switchSuggestions(client, false);
    const off = await startSession(client, "acptest", project);
    expect(await turn(client, off, "suggest")).toBe("done");
    expect(lastAgentText(known(await timeline(client, off)))).toBe("suggestions not offered");
    expect(await suggestionOf(client, off)).toBeUndefined();
  });
});
