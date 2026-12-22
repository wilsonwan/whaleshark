export const colourTokenGroups: ReadonlyArray<{
  group: string;
  tokens: ReadonlyArray<readonly [name: string, usage: string]>;
}> = [
  {
    group: "Surfaces",
    tokens: [
      ["--bg-canvas", "Main reading and conversation area"],
      ["--bg-surface", "Sidebar, tab strips, card headers"],
      ["--bg-surface-2", "Nested blocks, chips, inline code"],
      ["--bg-elevated", "Cards, inputs, menus, dialogs"],
      ["--bg-hover", "Hover fill of rows and buttons"],
      ["--bg-active", "Selected row or tab"],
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
      ["--btn-primary-bg", "Primary button fill"],
      ["--btn-primary-fg", "Primary button text and icon"],
    ],
  },
  {
    group: "Status",
    tokens: [
      ["--status-appr-bg", "Approval and question card fill"],
      ["--status-appr-border", "Approval card border"],
      ["--status-appr-badge-bg", "Approval badge fill"],
      ["--status-appr-badge-fg", "Approval badge text"],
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
      ["--diff-hunk-bg", "Hunk header fill"],
      ["--diff-hunk-fg", "Hunk header text"],
      ["--user-msg-bg", "User message fill"],
      ["--user-msg-border", "User message border"],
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
    group: "Layers",
    tokens: [
      ["--shadow-float", "Shadow of floating layers"],
      ["--backdrop", "Fill behind a modal dialog"],
    ],
  },
];
