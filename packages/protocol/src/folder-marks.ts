import { z } from "zod";
import { missionIcons } from "./mission-icons.ts";

export const folderCustomIconsFeature = "folder-custom-icons";

/** The index is stored with the folder. Keep the order across versions. */
export const folderMarkColors = [
  { name: "Blue", light: "#245fc4", dark: "#83b4ff" },
  { name: "Indigo", light: "#4846b7", dark: "#aba5ff" },
  { name: "Purple", light: "#783cba", dark: "#c59aff" },
  { name: "Orchid", light: "#9b319d", dark: "#e794f1" },
  { name: "Pink", light: "#b12870", dark: "#fa93c3" },
  { name: "Rose", light: "#b41e49", dark: "#ff8fa6" },
  { name: "Red", light: "#b32825", dark: "#ff9085" },
  { name: "Orange", light: "#b0430d", dark: "#ffa567" },
  { name: "Amber", light: "#965b04", dark: "#f8bc54" },
  { name: "Olive", light: "#6c6a0c", dark: "#d3cf65" },
  { name: "Lime", light: "#477719", dark: "#a6d965" },
  { name: "Green", light: "#18753b", dark: "#72d58f" },
  { name: "Jade", light: "#007454", dark: "#58d5a9" },
  { name: "Teal", light: "#00736f", dark: "#4ed0c8" },
  { name: "Cyan", light: "#006e88", dark: "#5ccce8" },
  { name: "Sky", light: "#0367aa", dark: "#70c4ff" },
  { name: "Brown", light: "#875436", dark: "#deb18e" },
  { name: "Slate", light: "#4c6076", dark: "#afc2d6" },
] as const;

const symbols = new Map(missionIcons.map((entry) => [entry.icon, entry]));

function group(label: string, names: string) {
  return {
    label,
    entries: names.split(" ").map((name) => {
      const entry = symbols.get(name)!;
      const emoji = /\p{Emoji_Presentation}/u.test(entry.emoji)
        ? entry.emoji
        : entry.emoji + "\uFE0F";
      return { name, label: entry.label, emoji };
    }),
  };
}

export const folderSymbolGroups = [
  group(
    "Software",
    "folder code terminal database git-branch plug bug wrench hammer settings zap rocket",
  ),
  group(
    "Devices and networks",
    "monitor smartphone globe cloud bot link save printer satellite-dish",
  ),
  group(
    "Science and data",
    "brain microscope flask-conical atom dna telescope chart-column trending-up",
  ),
  group(
    "Planning",
    "target clipboard-list list-checks calendar clock timer alarm-clock pin bookmark tag",
  ),
  group(
    "Learning and writing",
    "notebook-pen pencil feather book-open library graduation-cap newspaper file-text",
  ),
  group(
    "Design and building",
    "lightbulb palette brush ruler puzzle package box brick-wall layers",
  ),
  group(
    "Home and work",
    "house building-2 landmark store factory sofa key lock shield scale briefcase piggy-bank credit-card receipt calculator",
  ),
  group(
    "People and play",
    "users baby heart stethoscope pill dumbbell bike volleyball trophy gamepad-2 dices",
  ),
  group("Arts and media", "music mic headphones camera image clapperboard video tv presentation"),
  group("Communication", "megaphone mail message-circle phone bell search eye hand"),
  group("Travel", "map map-pin compass plane car train-front sailboat tent mountain luggage flag"),
  group(
    "Nature",
    "tree-pine sprout flower-2 leaf sun moon snowflake flame droplet thermometer paw-print cat fish bird recycle",
  ),
  group(
    "Everyday life",
    "coffee utensils pizza cake wine shopping-cart shirt gift party-popper star ghost",
  ),
] as const;

export const maxFolderEmojiBytes = 64;

const encoder = new TextEncoder();
const picture = "(?:\\p{Emoji_Modifier_Base}\\uFE0F?[🏻-🏿]|(?![#*0-9🇦-🇿🏻-🏿])\\p{Emoji}\\uFE0F?)";
const flag = "(?:[🇦-🇿]{2}|🏴[\u{E0030}-\u{E0039}\u{E0061}-\u{E007A}]+\u{E007F})";
const keycap = "[0-9#*]\\uFE0F?\\u20E3";
export const folderEmojiPattern = new RegExp(
  `^(?:${flag}|${keycap}|${picture}(?:\\u200D${picture})*)$`,
  "u",
);

export function validFolderEmoji(value: string): boolean {
  return (
    value.length <= maxFolderEmojiBytes &&
    encoder.encode(value).length <= maxFolderEmojiBytes &&
    folderEmojiPattern.test(value)
  );
}

export const validFolderInitials = (value: string) => /^[\p{L}\p{Nd}]{1,2}$/u.test(value);

const color = z
  .int()
  .min(0)
  .max(folderMarkColors.length - 1);
export const folderMarkSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("symbol"),
    name: z.string().refine((name) => symbols.has(name), "expected a known symbol"),
    color,
  }),
  z.object({
    kind: z.literal("emoji"),
    value: z.string().refine(validFolderEmoji, "expected a single emoji of at most 64 bytes"),
  }),
  z.object({
    kind: z.literal("initials"),
    value: z.string().refine(validFolderInitials, "expected one or two letters or decimal digits"),
    color,
  }),
]);

export type FolderMark = z.output<typeof folderMarkSchema>;
