import { describe, expect, test } from "vite-plus/test";
import {
  compatible,
  featuresInUse,
  protocolMajor,
  serverFeatures,
  supportedFeatures,
} from "./version.ts";

describe("compatibility", () => {
  test("a version 1 client announces each feature it supports", () => {
    expect(protocolMajor).toBe(1);
    expect(supportedFeatures).toEqual([
      "dictation",
      "schedule-checks",
      "project-icons",
      "dictation-engines",
      "audio-attachments",
      "favorites",
      "read-aloud",
      "automation-notifications",
      "session-links",
      "phones",
      "timeline-edits",
      "github-sign-in",
      "github-tool",
      "saved-settings",
      "new-folder",
      "other-computers",
      "git-folders",
      "github-repositories",
      "hub",
      "hub-mcp",
      "record",
      "diagnostics",
      "record-receiver",
      "guests",
      "guest-notices",
      "guest-loans",
      "change-notices",
      "conversation-search",
      "dictation-recommend",
      "say-instead",
      "shared-projects",
      "side-chats",
      "queue-edits",
      "queue-actions",
      "file-names",
    ]);
  });

  test("a current client and server negotiate schedule checks and project icons", () => {
    expect(
      featuresInUse({ features: [...supportedFeatures] }, { features: [...serverFeatures] }),
    ).toEqual([
      "dictation",
      "schedule-checks",
      "project-icons",
      "dictation-engines",
      "audio-attachments",
      "favorites",
      "read-aloud",
      "automation-notifications",
      "session-links",
      "phones",
      "timeline-edits",
      "github-sign-in",
      "github-tool",
      "saved-settings",
      "new-folder",
      "other-computers",
      "git-folders",
      "github-repositories",
      "hub",
      "hub-mcp",
      "record",
      "diagnostics",
      "record-receiver",
      "guests",
      "guest-notices",
      "guest-loans",
      "change-notices",
      "conversation-search",
      "dictation-recommend",
      "say-instead",
      "shared-projects",
      "side-chats",
      "queue-edits",
      "queue-actions",
      "file-names",
    ]);
  });

  test("an older server cannot negotiate schedule checks", () => {
    expect(
      featuresInUse(
        { features: [...supportedFeatures] },
        { features: ["dictation", "portForwardStreams"] },
      ),
    ).toEqual(["dictation"]);
  });

  test("a server announces every feature it offers", () => {
    expect(serverFeatures).toEqual([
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
      "change-notices",
      "conversation-search",
      "dictation-recommend",
      "say-instead",
      "shared-projects",
      "side-chats",
      "terminal-read",
      "file-names",
    ]);
  });

  test("equal majors can talk, whatever else differs", () => {
    expect(compatible({ protocol: 1 }, { protocol: 1 })).toBe(true);
    expect(compatible({ protocol: 7 }, { protocol: 7 })).toBe(true);
  });

  test("different majors cannot, in both directions", () => {
    expect(compatible({ protocol: 1 }, { protocol: 2 })).toBe(false);
    expect(compatible({ protocol: 2 }, { protocol: 1 })).toBe(false);
    expect(compatible({ protocol: 1 }, { protocol: 0 })).toBe(false);
  });

  test("the flags in use are those both sides announced", () => {
    expect(featuresInUse({ features: ["a", "b", "c"] }, { features: ["c", "a", "d"] })).toEqual([
      "a",
      "c",
    ]);
    expect(featuresInUse({ features: [] }, { features: ["a"] })).toEqual([]);
    expect(featuresInUse({ features: ["a", "a"] }, { features: ["a"] })).toEqual(["a"]);
  });

  test("flags only the other side announced, such as unknown ones, are ignored", () => {
    expect(
      featuresInUse({ features: [...supportedFeatures] }, { features: ["from.the.future"] }),
    ).toEqual([]);
  });
});
