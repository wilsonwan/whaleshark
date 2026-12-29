import { missionColors } from "@whaleshark/protocol";

export const colourTokenGroups: ReadonlyArray<{
  group: string;
  tokens: ReadonlyArray<readonly [name: string, usage: string]>;
}> = [
  {
    group: "Surfaces",
    tokens: [
      ["--bg-window", "Behind everything: the window and the sidebar"],
      ["--bg-window-hover", "Hover on the window's background"],
      ["--bg-sheet", "The page itself"],
      ["--bg-fill", "Quiet fill on a sheet: cards, fields, buttons, code"],
      ["--bg-fill-strong", "Stronger fill: pressed or chosen"],
      ["--bg-float", "What floats: menus, dialogs, tooltips"],
    ],
  },
  {
    group: "Borders",
    tokens: [
      ["--border-subtle", "Pane dividers, resting cards"],
      ["--border-strong", "Buttons, inputs, active cards"],
    ],
  },
  {
    group: "Text",
    tokens: [
      ["--text-primary", "Main text, titles, code"],
      ["--text-muted", "Secondary labels, descriptions, inactive tabs, an off switch's thumb"],
      ["--text-subtle", "Timestamps, connection names, key hints"],
    ],
  },
  {
    group: "Accent",
    tokens: [
      ["--accent", "Links, focus rings, selection, checked controls"],
      ["--accent-hover", "Accent on hover"],
      ["--accent-fg", "Text or icon on a solid accent or error fill, an on switch's thumb"],
      ["--accent-soft", "Tinted accent fill"],
      ["--accent-border", "Border of tinted accent elements"],
    ],
  },
  {
    group: "Status",
    tokens: [
      ["--status-appr-border", "Border of a card that needs the owner"],
      ["--status-appr-badge-bg", "Fill of what needs the owner"],
      ["--status-appr-badge-fg", "Text of what needs the owner"],
      ["--status-working", "Running"],
      ["--status-done", "Done, passing, added"],
      ["--status-error", "Failed, error"],
    ],
  },
  {
    group: "Diffs and messages",
    tokens: [
      ["--diff-add-bg", "Added line fill"],
      ["--diff-add-fg", "Added line text"],
      ["--diff-del-bg", "Removed line fill"],
      ["--diff-del-fg", "Removed line text"],
      ["--diff-add-word", "Added words fill"],
      ["--diff-del-word", "Removed words fill"],
      ["--diff-blue-bg", "Added line fill in blue and orange"],
      ["--diff-blue-fg", "Added line text in blue and orange"],
      ["--diff-orange-bg", "Removed line fill in blue and orange"],
      ["--diff-orange-fg", "Removed line text in blue and orange"],
      ["--diff-blue-word", "Added words fill in blue and orange"],
      ["--diff-orange-word", "Removed words fill in blue and orange"],
      ["--diff-hunk-bg", "Hunk header fill"],
      ["--diff-hunk-fg", "Hunk header text"],
      ["--user-msg-bg", "User message fill"],
    ],
  },
  {
    group: "Code",
    tokens: [
      ["--syn-kw", "Code: keywords"],
      ["--syn-fn", "Code: functions"],
      ["--syn-str", "Code: strings"],
      ["--syn-type", "Code: types"],
      ["--syn-num", "Code: numbers"],
    ],
  },
  {
    group: "Charts",
    tokens: [
      ["--chart-1", "First series of a chart in a visual"],
      ["--chart-2", "Second series"],
      ["--chart-3", "Third series"],
      ["--chart-4", "Fourth series"],
      ["--chart-5", "Fifth series"],
      ["--chart-6", "Sixth series"],
    ],
  },
  {
    group: "Looks of projects",
    tokens: missionColors.flatMap((colour) => [
      [`--look-${colour}`, `Icon of a ${colour} project`] as const,
      [`--look-${colour}-soft`, `Fill of a ${colour} project`] as const,
    ]),
  },
  {
    group: "Layers",
    tokens: [
      ["--shadow-float", "Shadow of floating layers"],
      ["--backdrop", "Fill behind a modal dialog"],
    ],
  },
];
