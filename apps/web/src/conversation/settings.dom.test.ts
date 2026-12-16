import { describe, expect, test } from "vite-plus/test";
import { changeConversationSettings, defaultSettings, readConversationSettings } from "./settings";

describe("conversation settings", () => {
  test("are kept, and anything unknown falls back to the defaults", () => {
    localStorage.removeItem("whaleshark.conversation");
    expect(readConversationSettings()).toEqual(defaultSettings);
    changeConversationSettings({ pauseMs: 1800, read: "first" });
    expect(readConversationSettings()).toEqual({ pauseMs: 1800, read: "first" });
    localStorage.setItem("whaleshark.conversation", JSON.stringify({ pauseMs: 5, read: "all" }));
    expect(readConversationSettings()).toEqual(defaultSettings);
    localStorage.setItem("whaleshark.conversation", "{");
    expect(readConversationSettings()).toEqual(defaultSettings);
  });
});
