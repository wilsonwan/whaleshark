import { createHash } from "node:crypto";
import {
  appOfStamp,
  deviceChange,
  maxNoticeTitleLength,
  maxSessionLineLength,
  type Notification,
  type SettingStamp,
} from "@whaleshark/protocol";
import { visibleLine } from "../hub/notice.ts";

/** Something changed longer ago than this is no news. */
const newsMs = 24 * 60 * 60_000;

/** A notice that has its own words, and the id and time that each computer gives it alike. */
export type ChangeNotice = Pick<Notification, "change" | "cause" | "title" | "text" | "by"> &
  Partial<Pick<Notification, "id" | "at">>;

const titled = (title: string) => visibleLine(title, maxNoticeTitleLength);

export function deviceLetIn(key: string, name: string, by: string | undefined): ChangeNotice {
  return {
    change: deviceChange(key),
    cause: "device-let-in",
    title: titled(`${name} was let in`),
    by,
  };
}

/**
 * What to tell of the hub that a person chose, or undefined when that is no news. `name` is
 * undefined when no hub is chosen, and null when nobody here knows its name.
 */
export function hubChanged(
  stamp: SettingStamp,
  name: string | null | undefined,
  now: number,
): ChangeNotice | undefined {
  if (now - stamp.at > newsMs) return undefined;
  const change = createHash("sha256")
    .update(`${stamp.at} ${stamp.count} ${stamp.by}`)
    .digest("hex")
    .slice(0, 32);
  return {
    id: `hub-${change}`,
    at: Math.min(stamp.at, now),
    change: "hub",
    cause: "hub-changed",
    ...(name === undefined
      ? { title: "The hub was turned off" }
      : {
          title: titled(`${name ?? "Another computer"} is your hub now`),
          text: "Your computers hand their notices to it",
        }),
    by: appOfStamp(stamp),
  };
}

/** `computers`: how many may use the server, or null for every one that joined. */
export function mcpShared(
  server: { id: string; name: string },
  computers: number | null,
  by: string | undefined,
): ChangeNotice {
  const who =
    computers === null
      ? "all your computers"
      : computers === 1
        ? "1 computer"
        : `${computers} computers`;
  return {
    change: `mcp-${server.id}`,
    cause: "mcp-shared",
    title: titled(`${server.name} was shared`),
    text: visibleLine(`MCP server for ${who}`, maxSessionLineLength),
    by,
  };
}
