import { scheduleTools } from "./schedule-tools.ts";
import {
  agentDesktopsFeature,
  serverFeatures,
  errorCode,
  maxHoldReasonLength,
  maxNoticeLength,
} from "@whaleshark/protocol";
import { z } from "zod";
import { MethodError } from "../method-error.ts";
import { browserAct, browserOpen, browserScreenshot } from "./browser-act.ts";
import { browserRead } from "./browser-read.ts";
import { mcpAddServer } from "./mcp-add-server.ts";
import { askForSecret } from "./ask-for-secret.ts";
import { checkPage } from "./check-page.ts";
import { desktopTools } from "./desktop-tools.ts";
import { driverArchive } from "../devices/desktop-install.ts";
import { deviceTools } from "./device-tools.ts";
import { recordTools } from "./record-tools.ts";
import { readPage } from "./read-page.ts";
import { defineTool, textInput, type ToolEntry } from "./catalogue.ts";
import { forgeWriteTools } from "./forge-write-tools.ts";
import { watchTool } from "./watch-tool.ts";
import { forgeTools } from "./forge-tools.ts";
import { missionTools } from "./mission-tools.ts";
import { sessionTools, subagentTools } from "./session-tools.ts";
import { settingsTools } from "./settings-tools.ts";
import { showPage } from "./show-page.ts";
import { showProof } from "./show-proof.ts";
import { terminalTools } from "./terminal-tools.ts";

export const maxNoticesPerMinute = 20;
const minuteMs = 60_000;

export const shownText = "Shown.";
export const tooManyNoticesText = `This session showed ${maxNoticesPerMinute} messages in the last minute, its most, so this one was not shown. Try again in a minute.`;

export const maxHoldMinutes = 60;
export const holdEndedText = "The session is no longer held working.";

/** A time of day as the server's local clock shows it, such as 14:05. */
export function localTime(ms: number): string {
  return new Date(ms).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
}

function showMessage(): ToolEntry {
  const shown = new Map<string, number[]>();
  return defineTool({
    name: "show_message",
    title: "Show a message",
    description: `Shows the user a message on this session's timeline, drawn as Markdown. Works with or without a running turn, so you can report what a command running in the background found. At most ${maxNoticesPerMinute} messages a minute. Returns "Shown.".`,
    area: "messages",
    input: z.object({ text: textInput(maxNoticeLength) }),
    core: true,
    askFirst: false,
    needsTurn: false,
    run: ({ session, input, sessions, now }) => {
      const since = now() - minuteMs;
      const recent = (shown.get(session) ?? []).filter((at) => at > since);
      if (recent.length >= maxNoticesPerMinute) {
        shown.set(session, recent);
        return { error: tooManyNoticesText };
      }
      sessions.addNotice(session, input.text);
      shown.set(session, [...recent, now()]);
      return { text: shownText };
    },
  });
}

const keepWorking = defineTool({
  name: "keep_working",
  title: "Keep the session working",
  description: `Keeps this session marked working after your turn ends, while something you started goes on, such as a build in the background, so that the user sees it is not done and your process is not closed for being idle. Give what is running as the reason and how many minutes to hold, at most ${maxHoldMinutes}. A later call replaces the hold; 0 minutes ends it. The hold also ends when the user stops the session. Returns at once with the time the hold ends.`,
  area: "sessions",
  input: z.object({
    reason: textInput(maxHoldReasonLength),
    minutes: z.int().min(0).max(maxHoldMinutes),
  }),
  core: true,
  askFirst: false,
  needsTurn: false,
  run: ({ session, input, sessions, now }) => {
    if (input.minutes === 0) {
      sessions.setHold(session, undefined);
      return { text: holdEndedText };
    }
    const until = now() + input.minutes * minuteMs;
    try {
      sessions.setHold(session, { reason: input.reason, until });
    } catch (error) {
      if (error instanceof MethodError && error.code === errorCode.sessionBusy)
        return {
          error: "session_busy: Work is moving into a worktree",
          code: errorCode.sessionBusy,
        };
      if (
        !(error instanceof MethodError) ||
        (error.code !== errorCode.limitReached && error.code !== errorCode.projectPaused)
      )
        throw error;
      return { error: `${error.code}: ${error.message}`, code: error.code };
    }
    return { text: `The session is held working until ${localTime(until)}, local time.` };
  },
});

/** Excludes `find_tools`; `catalogueOf` adds it. */
export function firstTools(
  features: readonly string[] = serverFeatures,
  platform: NodeJS.Platform = process.platform,
): ToolEntry[] {
  return [
    showMessage(),
    keepWorking,
    askForSecret,
    showPage(),
    checkPage,
    showProof,
    readPage,
    browserOpen,
    browserRead,
    browserAct,
    browserScreenshot,
    ...terminalTools,
    ...deviceTools,
    ...(platform === "linux" &&
    features.includes(agentDesktopsFeature) &&
    driverArchive(process.arch)
      ? desktopTools
      : []),
    ...recordTools,
    ...sessionTools,
    ...scheduleTools,
    ...missionTools,
    ...subagentTools,
    ...settingsTools,
    mcpAddServer,
    ...forgeTools,
    ...forgeWriteTools,
    watchTool,
  ];
}
