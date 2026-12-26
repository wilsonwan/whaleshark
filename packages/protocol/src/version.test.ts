import { describe, expect, test } from "vite-plus/test";
import { compatible, featuresInUse, serverFeatures } from "./version.ts";

describe("compatibility", () => {
  test("a server announces every feature it offers", () => {
    expect(serverFeatures).toEqual([
      "dictation",
      "portForwardStreams",
      "schedule-checks",
      "clientRequests",
      "browserActions",
      "browserFilm",
      "browserPreview",
      "project-icons",
      "favicons",
      "dictation-engines",
      "voice-replies",
      "audio-attachments",
      "favorites",
      "read-aloud",
      "automation-notifications",
      "session-links",
      "git-stop",
      "phones",
      "phone-names",
      "visualChecks",
      "grown-items",
      "timeline-edits",
      "agent-fields",
      "phoneDoor",
      "github-sign-in",
      "github-tool",
      "forge-comparison",
      "forge-confirmation",
      "github-revert",
      "forge-since-look",
      "saved-settings",
      "kept-filters",
      "new-folder",
      "no-folder",
      "other-computers",
      "git-switch",
      "git-folders",
      "git-commits",
      "git-auto-stage",
      "git-init",
      "git-status-pages",
      "put-on-github",
      "review-requests",
      "pull-chains",
      "github-repositories",
      "github-run-approval",
      "hub",
      "hub-mcp",
      "computer-links",
      "hub-reach",
      "image-read",
      "session-ports",
      "record",
      "diagnostics",
      "queue-edits",
      "queue-revisions",
      "message-keys",
      "changed-variables",
      "changed-settings",
      "replace-variable",
      "queue-actions",
      "record-receiver",
      "guests",
      "guest-notices",
      "guest-loans",
      "guests-outside",
      "change-notices",
      "conversation-search",
      "session-search",
      "dictation-recommend",
      "answer-attachments",
      "say-instead",
      "shared-projects",
      "side-chats",
      "replace-side-chat",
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
      "proofs",
      "file-names",
      "file-views",
      "go-on",
      "sessions-go-on",
      "project-places",
      "project-relocation",
      "skills",
      "project-choices",
      "project-removal-count",
      "folder-commands",
      "folder-pins",
      "going-back",
      "guarded-edits",
      "quote-places",
      "keep-runs",
      "manual-wake",
      "suggest-name",
      "delete-session",
      "missions",
      "start-anew",
      "computer-use",
      "agent-updates",
      "archive-after-merge",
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
});
