import { dictationStateSchema, errorCode } from "@whaleshark/protocol";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { setupConnection, setupHandlers } from "../test-connection.ts";

const folders: string[] = [];

afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function connect() {
  const dataDir = mkdtempSync(join(tmpdir(), "ws-dictation-"));
  folders.push(dataDir);
  const setup = setupConnection({ handlers: setupHandlers({ dataDir }) });
  setup.hello();
  return { ...setup, dataDir };
}

describe("the dictation methods", () => {
  test("the server announces dictation in its hello", () => {
    const { sent } = connect();
    expect(sent[0]).toMatchObject({
      type: "hello",
      features: [
        "dictation",
        "portForwardStreams",
        "schedule-checks",
        "clientRequests",
        "browserActions",
        "project-icons",
        "dictation-engines",
        "audio-attachments",
        "favorites",
        "read-aloud",
        "automation-notifications",
        "session-links",
        "phones",
        "phone-names",
        "visualChecks",
        "grown-items",
        "timeline-edits",
        "agent-fields",
        "phoneDoor",
        "github-sign-in",
        "github-tool",
        "saved-settings",
        "new-folder",
        "other-computers",
        "git-folders",
        "github-repositories",
        "hub",
        "hub-mcp",
        "hub-reach",
        "image-read",
        "session-ports",
        "record",
        "diagnostics",
        "queue-edits",
        "message-keys",
        "changed-variables",
        "changed-settings",
        "queue-actions",
        "record-receiver",
        "guests",
        "guest-notices",
        "guest-loans",
        "guests-outside",
        "change-notices",
        "conversation-search",
        "dictation-recommend",
        "say-instead",
        "shared-projects",
        "side-chats",
        "terminal-read",
        "devices",
        "device-input",
        "device-use",
        "device-start",
        "device-make",
        "device-phones",
        "device-pair",
        "device-tools",
        "builds",
        "build-files",
        "file-names",
        "go-on",
        "sessions-go-on",
        "project-places",
        "skills",
        "project-choices",
        "going-back",
        "keep-runs",
      ],
    });
  });

  test("a subscriber gets the state, then each change as an event", () => {
    const { sent, request } = connect();
    request(1, "dictation.subscribe", {});
    const reply = sent.find((message) => message.type === "reply" && message.id === 1);
    expect(reply).toMatchObject({
      result: { model: "cohere-2-nano", device: "auto", engine: { state: "stopped" } },
    });
    if (reply?.type !== "reply") throw new Error("expected a reply");
    expect(dictationStateSchema.parse(reply.result).models).toHaveLength(7);
    request(2, "dictation.configure", { device: "cpu" });
    expect(sent.filter((message) => message.type === "event")).toEqual([
      expect.objectContaining({
        name: "dictation.changed",
        data: expect.objectContaining({ device: "cpu" }),
      }),
    ]);
    expect(sent.at(-1)).toEqual({ type: "reply", id: 2, result: {} });
  });

  test("an unknown model is invalid params, and configure needs a model or a device", async () => {
    const { sent, request } = connect();
    request(1, "dictation.configure", { model: "whisper" });
    request(2, "dictation.configure", {});
    request(3, "dictation.download", { model: "whisper" });
    await vi.waitFor(() => expect(sent).toHaveLength(4));
    for (const id of [1, 2, 3]) {
      expect(sent.find((message) => message.type === "reply" && message.id === id)).toMatchObject({
        error: { code: errorCode.invalidParams },
      });
    }
  });

  test("a model is recommended for the languages of the person", () => {
    const { sent, request } = connect();
    request(1, "dictation.configure", { model: "parakeet-tdt-v3" });
    request(2, "dictation.recommend", { languages: ["sv-SE", "en"] });
    request(3, "dictation.recommend", { languages: ["not a tag"] });
    expect(sent.find((message) => message.type === "reply" && message.id === 2)).toMatchObject({
      result: { model: "parakeet-tdt-v3" },
    });
    expect(sent.find((message) => message.type === "reply" && message.id === 3)).toMatchObject({
      error: { code: errorCode.invalidParams },
    });
  });

  test("nothing to cancel and no GPU failure to forget are not errors", () => {
    const { sent, request } = connect();
    request(1, "dictation.cancelDownload", { model: "cohere-2" });
    request(2, "dictation.resetGpu", {});
    expect(sent.slice(1)).toEqual([
      { type: "reply", id: 1, result: {} },
      { type: "reply", id: 2, result: {} },
    ]);
  });
});

describe("the engine's library", () => {
  test("nothing outside the dictation folder imports transcribe-cpp, and inside it only the real backend", () => {
    const root = join(import.meta.dirname, "..", "..", "..", "..");
    const importers = ["apps", "packages", "scripts"]
      .flatMap((top) => sourceFiles(join(root, top)))
      .filter((path) =>
        /(?:\bfrom|\bimport\()\s*["']transcribe-cpp["']/.test(readFileSync(path, "utf8")),
      )
      .map((path) => relative(root, path));
    expect(importers.filter((path) => !path.endsWith(".test.ts"))).toEqual([
      "apps/server/src/dictation/real-backend.ts",
      "scripts/server-bundle-check.ts",
    ]);
  });
});

function sourceFiles(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === "node_modules" || entry.name === "dist") return [];
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}
