import { expect, test, vi } from "vite-plus/test";
import {
  addButtonIn,
  addProjectButton,
  completedWorktreeRow,
  connectedToMachine,
  dialogTitled,
  checkDictation,
  checkNotifications,
  dictationModels,
  transcriptionShown,
  settingsPageButton,
  projectRowShown,
  connectionText,
  defaultTurnMissing,
  onlySmokeSessionShown,
  replyStreaming,
  sampleRowShown,
  sampleRowTitle,
  sendButton,
  sentAttachments,
  sessionRowCount,
  shellRendered,
  smokeSessionRow,
  smokeSessionState,
  smokeSessionTitle,
  smokeSessionPinned,
  drawerButton,
  drawerCount,
  menuItem,
  titleField,
  failureNotice,
  stopButton,
  stoppedShown,
  messageField,
  newSessionButton,
  pickerText,
  choose,
  modePicker,
  modePickerText,
  optionNamed,
  panelButton,
  panelTitle,
  ranCount,
  viewPicker,
  viewPickerText,
  queueRow,
  queueRowCount,
  waitingLineShown,
  rowButton,
  userMessageCount,
  buildNoticeShown,
  secretProvided,
  agentReplyShown,
  modelReply,
  contextMeter,
  contextPercentShown,
  contextPopover,
  popoverButton,
  popoverPercentShown,
  compactionShown,
  buttonWithText,
  chosenMachine,
  fieldLabelled,
  listedMachines,
  machineItem,
} from "./smoke-page";

function page(html: string) {
  const root = document.createElement("div");
  root.innerHTML = html;
  return root;
}

const sidebar = (inner: string) => `<aside aria-label="Sidebar">${inner}</aside>`;
const button = (text: string) => `<button aria-label="Connections: ${text}">${text}</button>`;

test("the smoke check waits for the shell and its window controls", () => {
  const controls =
    '<button aria-label="Minimise"></button><button aria-label="Maximise"></button><button aria-label="Close"></button>';
  const main = '<main aria-label="Main"><div data-view="new-session"></div></main>';
  expect(shellRendered(page(sidebar("") + main + controls))).toBe(true);
  expect(shellRendered(page(sidebar("") + main))).toBe(false);
  expect(shellRendered(page(main + controls))).toBe(false);
  const open = '<main aria-label="Main"><section aria-label="Conversation"></section></main>';
  expect(shellRendered(page(sidebar("") + open + controls))).toBe(false);
  expect(
    shellRendered(
      page(sidebar('<div data-view="new-session"></div>') + "<main></main>" + controls),
    ),
  ).toBe(false);
});

test("the smoke check reads the Connections button, and waits for a machine's name", () => {
  expect(connectionText(page(sidebar("")))).toBeNull();
  expect(connectionText(page(sidebar(button("Connecting"))))).toBe("Connecting");
  expect(connectedToMachine(page(sidebar(button("Connected to forge"))))).toBe(true);
  expect(connectedToMachine(page(sidebar(button("Connected"))))).toBe(false);
  expect(connectedToMachine(page(sidebar(button("Server not running"))))).toBe(false);
  expect(connectedToMachine(page(button("Connected to forge")))).toBe(false);
});

const rowOf = (label: string) => `<li><button aria-label="${label}">${label}</button></li>`;
const sessionsList = (...labels: string[]) =>
  `<ul aria-label="Sessions">${labels.map(rowOf).join("")}</ul>`;
const smokeLabel = (state: string) => `New session, smoke-session, Fake agent, ${state}`;

test("the smoke check finds the smoke session's row and its state", () => {
  expect(smokeSessionRow(page(sidebar("<p>No sessions yet</p>")))).toBeNull();
  expect(smokeSessionState(page(sidebar("")))).toBeNull();
  for (const state of ["Idle", "Working", "Done", "Stopped", "Error"]) {
    const root = page(sidebar(sessionsList(smokeLabel(state))));
    expect(smokeSessionRow(root)?.getAttribute("aria-label")).toBe(smokeLabel(state));
    expect(smokeSessionState(root)).toBe(state);
  }
  expect(smokeSessionState(page(sidebar(sessionsList(smokeLabel("Asleep")))))).toBeNull();
  expect(smokeSessionRow(page(sidebar(sessionsList("Fix, smoke-session, Idle"))))).toBeNull();
  expect(
    smokeSessionRow(page(sidebar(sessionsList("Fix, smoke-session, Other agent, Idle")))),
  ).toBeNull();
  expect(smokeSessionRow(page(sessionsList(smokeLabel("Idle"))))).toBeNull();
  expect(smokeSessionRow(page(sidebar(sessionsList(`${smokeLabel("Idle")}, extra`))))).toBeNull();
  const needsYou = `<ul aria-label="Needs you">${rowOf(smokeLabel("Idle"))}</ul>`;
  expect(smokeSessionRow(page(sidebar(needsYou)))).toBeNull();
});

test("the smoke check reads the smoke session's title, marks and pin, in Sessions or Archived", () => {
  const label = "smoke renamed, smoke-session, Fake agent, Done, unread, pinned";
  const pinned = `<li><button aria-label="${label}"><svg data-pinned></svg></button></li>`;
  const root = page(sidebar(`<ul aria-label="Sessions">${pinned}</ul>`));
  expect(smokeSessionTitle(root)).toBe("smoke renamed");
  expect(smokeSessionState(root)).toBe("Done");
  expect(smokeSessionPinned(root)).toBe(true);
  expect(smokeSessionPinned(page(sidebar(sessionsList(smokeLabel("Done")))))).toBe(false);
  const archived = page(sidebar(`<ul aria-label="Archived">${rowOf(smokeLabel("Done"))}</ul>`));
  expect(smokeSessionRow(archived)).toBeNull();
  expect(smokeSessionRow(archived, "Archived")).not.toBeNull();
});

test("the smoke check finds a drawer's button and its count, menu items and the title field", () => {
  const trigger = (count: string) =>
    `<button><span>Snoozed</span></button><button><span>Archived</span>${count}<svg></svg></button>`;
  const counted = page(sidebar(trigger("<span>1</span>")));
  expect(drawerButton(counted, "Archived")?.textContent).toBe("Archived1");
  expect(drawerCount(counted, "Archived")).toBe("1");
  expect(drawerCount(page(sidebar(trigger(""))), "Archived")).toBeNull();
  expect(drawerButton(page(trigger("")), "Archived")).toBeNull();
  const menu = page(
    '<div role="menu"><div role="menuitem">Pin</div><div role="menuitem">Rename</div></div>',
  );
  expect(menuItem(menu, "Pin")?.textContent).toBe("Pin");
  expect(menuItem(menu, "Archive")).toBeNull();
  expect(titleField(page(sidebar('<input aria-label="Session title">')))).not.toBeNull();
  expect(titleField(page('<input aria-label="Session title">'))).toBeNull();
  expect(failureNotice(page(sidebar("<div data-notice>Could not pin</div>")))).toBe(
    "Could not pin",
  );
  expect(failureNotice(page(sidebar("")))).toBeNull();
});

test("the smoke check wants exactly the smoke session's row, and none from the sample set", () => {
  const only = page(sidebar(sessionsList(smokeLabel("Idle"))));
  expect(sessionRowCount(only)).toBe(1);
  expect(onlySmokeSessionShown(only)).toBe(true);
  expect(onlySmokeSessionShown(page(sidebar("<p>No sessions yet</p>")))).toBe(false);
  const other = sessionsList(smokeLabel("Idle"), `${sampleRowTitle}, whaleshark, Idle`);
  expect(onlySmokeSessionShown(page(sidebar(other)))).toBe(false);
  const needsYou = `<ul aria-label="Needs you">${rowOf("Other, whaleshark, Idle")}</ul>`;
  expect(sessionRowCount(page(sidebar(sessionsList(smokeLabel("Idle")) + needsYou)))).toBe(2);
  expect(sampleRowShown(page(sidebar(other)))).toBe(true);
  expect(sampleRowShown(only)).toBe(false);
});

const conversation = (inner: string) => `<section aria-label="Conversation">${inner}</section>`;
const article = (label: string, text: string) => `<article aria-label="${label}">${text}</article>`;
const defaultTurn = [
  article("You", "default"),
  '<button aria-label="Thought">Thought</button>',
  '<button aria-label="Ran pnpm test">pnpm test</button>',
  article("Edited 2 files", "a.ts b.ts"),
  article("Fake agent", "Done."),
];

test("the smoke check requires the named note with the right emphasis", () => {
  const note = (body: string) =>
    page(conversation('<div role="note" aria-label="Session notice">' + body + "</div>"));
  expect(buildNoticeShown(note("The <strong>build</strong> passed."))).toBe(true);
  expect(buildNoticeShown(note("The build <strong>passed</strong>."))).toBe(false);
  expect(
    buildNoticeShown(
      page(conversation(article("Fake agent", "The <strong>build</strong> passed."))),
    ),
  ).toBe(false);
});

test("the smoke check needs Provided before the hash in the last reply", () => {
  const line = article("Secret requested", "<span data-end>Provided</span>");
  const reply = article("Fake agent", "<div data-body>SHA-256 of the secret: abc</div>");
  const later = article("Fake agent", "<div data-body>Other</div>");
  const check = (body: string) => secretProvided(page(conversation(body)), "abc");
  expect(check(line + reply)).toBe(true);
  expect(check(reply + line)).toBe(false);
  expect(check(line + reply + later)).toBe(false);
  expect(check(line.replace("Provided", "Declined") + reply)).toBe(false);
  const held = smokeLabel(
    "Working, working in the background: pnpm build in the background, pinned",
  );
  expect(smokeSessionState(page(sidebar(sessionsList(held))))).toBe("Working");
});

test("the smoke check says what a finished default turn still lacks", () => {
  expect(defaultTurnMissing(page(conversation(defaultTurn.join(""))))).toBeNull();
  const without = (index: number) => defaultTurn.filter((_, at) => at !== index).join("");
  expect(defaultTurnMissing(page(conversation(without(0))))).toMatch(/user message/);
  expect(defaultTurnMissing(page(conversation(without(1))))).toMatch(/thinking/);
  expect(defaultTurnMissing(page(conversation(without(2))))).toMatch(/command/);
  expect(defaultTurnMissing(page(conversation(without(3))))).toMatch(/edit/);
  expect(defaultTurnMissing(page(conversation(without(4))))).toMatch(/closing/);
  const before = [defaultTurn[4], ...defaultTurn.slice(0, 4)].join("");
  expect(defaultTurnMissing(page(conversation(before)))).toMatch(/closing/);
  expect(defaultTurnMissing(page(defaultTurn.join("")))).toMatch(/user message/);
  const single = article("Edited 1 file", "a.ts");
  const one = [...defaultTurn.slice(0, 3), single, defaultTurn[4]].join("");
  expect(defaultTurnMissing(page(conversation(one)))).toBeNull();
});

test("the smoke check sees a reply streaming after the slow message, and the Stopped mark", () => {
  const first = article("You", "default") + article("Fake agent", "Working on it");
  expect(replyStreaming(page(conversation(first)))).toBe(false);
  const approved = first + article("You", "approval") + article("Fake agent", "Working");
  expect(replyStreaming(page(conversation(approved)))).toBe(false);
  const second = approved + article("You", "slow");
  expect(replyStreaming(page(conversation(second)))).toBe(false);
  expect(replyStreaming(page(conversation(second + article("Fake agent", "Done."))))).toBe(false);
  expect(replyStreaming(page(conversation(second + article("Fake agent", "Working on"))))).toBe(
    true,
  );
  expect(stoppedShown(page(conversation(second)))).toBe(false);
  expect(stoppedShown(page(conversation(second + article("Stopped", "Stopped"))))).toBe(true);
  expect(stoppedShown(page(article("Stopped", "Stopped")))).toBe(false);
});

test("the smoke check finds the composer's field and its Send and Stop buttons", () => {
  const root = page(
    '<textarea aria-label="Message"></textarea><button aria-label="Send"></button><button aria-label="Stop"></button>',
  );
  expect(messageField(root)?.tagName).toBe("TEXTAREA");
  expect(sendButton(root)?.getAttribute("aria-label")).toBe("Send");
  expect(stopButton(root)?.getAttribute("aria-label")).toBe("Stop");
  expect(messageField(page(""))).toBeNull();
  expect(sendButton(page(""))).toBeNull();
  expect(stopButton(page(""))).toBeNull();
});

test("the smoke check finds the Add project button, a dialog by its title, and its add button", () => {
  const root = page(
    sidebar('<button aria-label="Search"></button><button aria-label="Add project"></button>') +
      '<div role="dialog" aria-labelledby="t1"><h2 id="t1">Add project</h2>' +
      "<button>Cancel</button><button>Add project</button></div>",
  );
  document.body.append(root);
  try {
    expect(addProjectButton(root)?.getAttribute("aria-label")).toBe("Add project");
    const dialog = dialogTitled(root, "Add project");
    expect(dialog?.getAttribute("role")).toBe("dialog");
    expect(dialogTitled(root, "Projects")).toBeNull();
    expect(addButtonIn(dialog!)?.textContent).toBe("Add project");
    expect(addProjectButton(page('<button aria-label="Add project"></button>'))).toBeNull();
  } finally {
    root.remove();
  }
});

test("the smoke check sees a project's row on the Projects page", () => {
  const projects = (rows: string) =>
    '<div role="dialog" aria-labelledby="t2"><h2 id="t2">Projects</h2>' +
    '<section aria-labelledby="g1"><h3 id="g1">Projects</h3><div>' +
    rows +
    "</div></section></div>";
  const row = (name: string) =>
    `<div><span>${name}</span><span><span>/tmp/x/${name}</span></span></div>`;
  for (const [html, shown] of [
    [projects(row("smoke-project")), true],
    [projects(row("other")), false],
    [projects(row("smoke-project-2")), false],
    [
      `<div role="dialog" aria-labelledby="t3"><h2 id="t3">General</h2>${row("smoke-project")}</div>`,
      false,
    ],
  ] as const) {
    const root = page(html);
    document.body.append(root);
    try {
      expect(projectRowShown(root, "smoke-project")).toBe(shown);
    } finally {
      root.remove();
    }
  }
});

test("the smoke check finds the sidebar's New session button, not a session row of that name", () => {
  const row = '<button aria-label="New session, smoke-session, Idle"></button>';
  expect(newSessionButton(page(sidebar(row)))).toBeNull();
  expect(newSessionButton(page('<button aria-label="New session"></button>'))).toBeNull();
  const root = page(sidebar(row + '<button aria-label="New session"></button>'));
  expect(newSessionButton(root)?.getAttribute("aria-label")).toBe("New session");
});

test("the smoke check reads what the New session view's pickers show", () => {
  const picker = (label: string, value: string) =>
    `<button role="combobox" aria-label="${label}"><span>${value}</span></button>`;
  const view = (inner: string) =>
    `<main aria-label="Main"><div data-view="new-session">${inner}</div></main>`;
  const root = page(view(picker("Project", "smoke-session") + picker("Agent", "Fake agent")));
  expect(pickerText(root, "Project")).toBe("smoke-session");
  expect(pickerText(root, "Agent")).toBe("Fake agent");
  expect(pickerText(page(view(picker("Project", "x"))), "Agent")).toBeNull();
  expect(pickerText(page(picker("Project", "x")), "Project")).toBeNull();
});

test("the smoke check finds a settings page button only in the open settings window", () => {
  const nav =
    '<nav aria-label="Settings pages"><button>General</button><button>Dictation</button></nav>';
  expect(settingsPageButton(page(nav), "Dictation")).toBeNull();
  const root = page(`<div role="dialog">${nav}</div>`);
  expect(settingsPageButton(root, "Dictation")?.textContent).toBe("Dictation");
  expect(settingsPageButton(root, "Dict")).toBeNull();
});

test("the smoke check reads the models of the Dictation page, and none elsewhere", () => {
  const table =
    '<div role="radiogroup" aria-label="Model">' +
    '<span role="radio" aria-labelledby="m1"></span><span id="m1">Cohere Transcribe 2 Nano</span>' +
    '<span role="radio" aria-labelledby="m2"></span><span id="m2">Qwen3-ASR 1.7B</span></div>';
  const dialog = (title: string, inner: string) =>
    `<div role="dialog" aria-labelledby="d"><h2 id="d">${title}</h2>${inner}</div>`;
  const group =
    '<section><h3>Transcription</h3><div role="radiogroup"><span role="radio"></span></div></section>';
  for (const [html, models, transcription] of [
    [dialog("Dictation", group + table), ["Cohere Transcribe 2 Nano", "Qwen3-ASR 1.7B"], true],
    [dialog("Dictation", table), ["Cohere Transcribe 2 Nano", "Qwen3-ASR 1.7B"]],
    [dialog("Dictation", ""), []],
    [dialog("Projects", group + table), []],
  ] as const) {
    const root = page(html);
    document.body.append(root);
    try {
      expect(dictationModels(root)).toEqual(models);
      expect(transcriptionShown(root)).toBe(transcription ?? false);
    } finally {
      root.remove();
    }
  }
});

const main = (inner: string) => `<main aria-label="Main">${inner}</main>`;
const permission = (text: string, busy = false) =>
  `<button role="combobox" aria-label="Permission mode"${busy ? ' aria-busy="true"' : ""}><span>${text}</span></button>`;

test("the smoke check reads the Permission mode picker of each view, and nothing while it is busy", () => {
  const root = page(
    main(
      `<div data-view="new-session">${permission("Full access")}</div>` +
        `<div data-view="session">${permission("Ask for everything")}</div>`,
    ),
  );
  expect(modePickerText(root, "new-session")).toBe("Full access");
  expect(modePickerText(root, "session")).toBe("Ask for everything");
  expect(modePicker(root, "session")?.getAttribute("aria-label")).toBe("Permission mode");
  const busy = page(main(`<div data-view="session">${permission("Full access", true)}</div>`));
  expect(modePicker(busy, "session")).not.toBeNull();
  expect(modePickerText(busy, "session")).toBeNull();
  expect(modePickerText(busy, "new-session")).toBeNull();
  expect(modePickerText(page(permission("Full access")), "session")).toBeNull();
  const other = `<button role="combobox" aria-label="Agent"><span>Fake agent</span></button>`;
  expect(modePicker(page(main(`<div data-view="session">${other}</div>`)), "session")).toBeNull();
});

test("the smoke check finds an option of an open list by the start of its name", () => {
  const list = (inner: string) => `<div role="listbox">${inner}</div>`;
  const option = (text: string) => `<div role="option">${text}</div>`;
  const root = page(
    list(option("Ask for everythingWhaleshark enforces this mode.") + option("Full accessx")),
  );
  expect(optionNamed(root, "Full access")?.textContent).toBe("Full accessx");
  expect(optionNamed(root, "Ask for everything")?.textContent).toContain("Ask");
  expect(optionNamed(root, "Auto")).toBeNull();
  expect(optionNamed(page(option("Full access")), "Full access")).toBeNull();
});

test("the smoke check reads the approvals panel's title and buttons, not the conversation's", () => {
  const view = (inner: string) => main(`<div data-view="session">${inner}</div>`);
  const panel = (id: string, title: string) =>
    `<section aria-labelledby="${id}"><div><h2 id="${id}">${title}</h2></div>` +
    "<div><button>Trust</button><button>Don't trust</button></div></section>";
  const talk = '<section aria-label="Conversation"><button>Trust</button></section>';
  const shown = (html: string, check: (root: HTMLElement) => void) => {
    const root = page(html);
    document.body.append(root);
    try {
      check(root);
    } finally {
      root.remove();
    }
  };
  shown(view(talk + panel("p1", "Trust this folder?")), (root) => {
    expect(panelTitle(root)).toBe("Trust this folder?");
    expect(panelButton(root, "Trust")?.textContent).toBe("Trust");
    expect(panelButton(root, "Don't trust")?.textContent).toBe("Don't trust");
    expect(panelButton(root, "Allow once")).toBeNull();
  });
  shown(
    view(
      '<section aria-labelledby="p4"><button aria-disabled="true">Decline</button><button aria-disabled="false">Provide</button><button disabled>Trust</button></section>',
    ),
    (root) => {
      expect(panelButton(root, "Provide")).not.toBeNull();
      expect(panelButton(root, "Decline")).toBeNull();
      expect(panelButton(root, "Trust")).toBeNull();
    },
  );
  shown(view(talk), (root) => {
    expect(panelTitle(root)).toBeNull();
    expect(panelButton(root, "Trust")).toBeNull();
  });
  shown(
    view(
      '<section aria-labelledby="p2"><h2 id="p2">The agent needs you</h2><div role="status">Loading the request…</div></section>',
    ),
    (root) => {
      expect(panelTitle(root)).toBe("The agent needs you");
      expect(panelButton(root, "Trust")).toBeNull();
    },
  );
  shown(view('<section aria-labelledby="p3"><h3 id="p3">Other</h3></section>'), (root) =>
    expect(panelTitle(root)).toBeNull(),
  );
});

test("the smoke check counts the command lines that ran", () => {
  const line = (label: string) => `<button aria-label="${label}"></button>`;
  const root = page(
    conversation(line("Ran pnpm install") + line("Running pnpm install") + line("Ran pnpm test")),
  );
  expect(ranCount(root, "pnpm install")).toBe(1);
  expect(ranCount(root, "pnpm test")).toBe(1);
  expect(ranCount(root, "pnpm build")).toBe(0);
  expect(ranCount(page(line("Ran pnpm install")), "pnpm install")).toBe(0);
});

test("the smoke check counts a command line with no output, named by its hidden text", () => {
  const quiet = (name: string) =>
    `<article><div><span class="sr-only">${name}</span></div></article>`;
  const root = page(
    conversation(quiet("Ran pnpm run step-1, done, 0.5s") + quiet("Running pnpm run step-2")),
  );
  expect(ranCount(root, "pnpm run step-1")).toBe(1);
  expect(ranCount(root, "pnpm run step-2")).toBe(0);
});

test("choosing opens a Select by a mouse press, then presses the option, and waits for the Select to say it is closed", async () => {
  const root = page(
    main(
      `<div data-view="session"><button role="combobox" aria-label="Permission mode">Ask</button></div>`,
    ),
  );
  document.body.append(root);
  try {
    const trigger = modePicker(root, "session")!;
    const seen: string[] = [];
    trigger.addEventListener("pointerdown", () => seen.push("trigger pointerdown"));
    trigger.addEventListener("mousedown", () => {
      seen.push("trigger mousedown");
      trigger.setAttribute("aria-expanded", "true");
      const list = document.createElement("div");
      list.setAttribute("role", "listbox");
      for (const label of ["Ask", "Full access"]) {
        const option = document.createElement("div");
        option.setAttribute("role", "option");
        option.textContent = label;
        let pressed = false;
        option.addEventListener("pointerdown", () => (pressed = true));
        option.addEventListener("click", () => {
          seen.push(`option ${label} clicked, pressed ${pressed}`);
          if (!pressed) return;
          trigger.textContent = label;
          setTimeout(() => trigger.setAttribute("aria-expanded", "false"), 0);
        });
        list.append(option);
      }
      document.body.append(list);
    });
    await choose(trigger, "Full access");
    expect(trigger.textContent).toBe("Full access");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(seen).toEqual([
      "trigger pointerdown",
      "trigger mousedown",
      "option Full access clicked, pressed true",
    ]);
  } finally {
    root.remove();
    document.querySelector('[role="listbox"]')?.remove();
  }
});

const picker = (label: string, value: string, extra = "") =>
  `<button role="combobox" aria-label="${label}"${extra}><span>${value}</span></button>`;

test("the smoke check reads any picker of a view by its label, and nothing while it is busy or disabled", () => {
  const root = page(
    main(
      `<div data-view="new-session">${picker("Model", "Default (Fake large)")}${picker("Thinking", "Default")}</div>` +
        `<div data-view="session">${picker("Model", "Fake large", ' aria-busy="true"')}${picker("Thinking", "High", " data-disabled")}</div>`,
    ),
  );
  expect(viewPicker(root, "new-session", "Model")?.getAttribute("aria-label")).toBe("Model");
  expect(viewPickerText(root, "new-session", "Model")).toBe("Default (Fake large)");
  expect(viewPickerText(root, "new-session", "Thinking")).toBe("Default");
  expect(viewPickerText(root, "session", "Model")).toBeNull();
  expect(viewPicker(root, "session", "Model")).not.toBeNull();
  expect(viewPickerText(root, "session", "Thinking")).toBeNull();
  expect(viewPickerText(root, "new-session", "Agent")).toBeNull();
  expect(viewPickerText(page(picker("Model", "x")), "session", "Model")).toBeNull();
});

const queueList = (...rows: string[]) =>
  `<ul aria-label="Queued messages">${rows.map((row) => `<li>${row}</li>`).join("")}</ul>`;
const steerRow = "<span>Steering:</span><span>left</span><span>Waiting for the agent</span>";
const followRow =
  '<span>Follow-up:</span><span>default</span><button aria-label="Edit"></button><button aria-label="Send now"></button><button aria-label="Remove"></button>';
const sessionOf = (inner: string) => main(`<div data-view="session">${inner}</div>`);

test("the smoke check finds the queue's rows by their kind, and counts them", () => {
  const both = page(sessionOf(queueList(steerRow, followRow)));
  expect(queueRow(both, "Steering:")?.textContent).toContain("left");
  expect(queueRow(both, "Follow-up:")?.textContent).toContain("default");
  expect(queueRowCount(both)).toBe(2);
  const quoting = page(
    sessionOf(queueList("<span>Follow-up:</span><span>Steering: a trick</span>")),
  );
  expect(queueRow(quoting, "Steering:")).toBeNull();
  const steerOnly = page(sessionOf(queueList(steerRow)));
  expect(queueRow(steerOnly, "Follow-up:")).toBeNull();
  expect(queueRow(page(sessionOf("")), "Steering:")).toBeNull();
  expect(queueRowCount(page(sessionOf("")))).toBe(0);
  expect(queueRow(page(queueList(steerRow)), "Steering:")).toBeNull();
  expect(rowButton(queueRow(both, "Follow-up:")!, "Send now")?.getAttribute("aria-label")).toBe(
    "Send now",
  );
  expect(rowButton(queueRow(both, "Steering:")!, "Send now")).toBeNull();
});

test("the smoke check sees the line that says queued messages wait", () => {
  const line = "<p>Queued messages wait. They send after the next reply that finishes.</p>";
  expect(waitingLineShown(page(sessionOf(line + queueList(followRow))))).toBe(true);
  expect(waitingLineShown(page(sessionOf("<p>Other words</p>" + queueList(followRow))))).toBe(
    false,
  );
  expect(waitingLineShown(page(line))).toBe(false);
});

test("the smoke check counts the user's messages that are exactly a text, and finds a reply", () => {
  const root = page(
    conversation(
      article("You", "default") +
        article("You", "default") +
        article("You", "default and more") +
        article("You", "left") +
        article("Fake agent", "Steered: left") +
        article("Fake agent", modelReply),
    ),
  );
  expect(userMessageCount(root, "default")).toBe(2);
  expect(userMessageCount(root, "left")).toBe(1);
  expect(userMessageCount(root, "slow")).toBe(0);
  expect(agentReplyShown(root, "Steered: left")).toBe(true);
  expect(agentReplyShown(root, modelReply)).toBe(true);
  expect(agentReplyShown(root, "Steered: right")).toBe(false);
  expect(agentReplyShown(page(article("Fake agent", "Steered: left")), "Steered: left")).toBe(
    false,
  );
  expect(modelReply).toBe("Running the model fake-large at the thinking level high.");
});

test("the smoke check reads the context meter and its popover", () => {
  const meter = (name: string) => `<button aria-label="${name}"></button>`;
  const shown = page(sessionOf(meter("Context: 42% used")));
  expect(contextMeter(shown)?.getAttribute("aria-label")).toBe("Context: 42% used");
  expect(contextPercentShown(shown)).toBe("42%");
  expect(contextPercentShown(page(sessionOf(meter("Context: not known yet"))))).toBeNull();
  expect(contextPercentShown(page(sessionOf("")))).toBeNull();
  expect(contextMeter(page(meter("Context: 42% used")))).toBeNull();
  const open = page(
    '<div role="dialog" aria-label="Context"><p>42% of the context used</p><p>84,000 of 200,000 tokens</p><button>Compact</button></div>',
  );
  const popover = contextPopover(open)!;
  expect(popoverPercentShown(popover)).toBe(true);
  expect(popoverButton(popover, "Compact")?.textContent).toBe("Compact");
  expect(popoverButton(popover, "Remove")).toBeNull();
  expect(contextPopover(page('<div role="dialog" aria-label="Other"></div>'))).toBeNull();
  expect(popoverPercentShown(page("<p>Shown after the agent's first reply</p>"))).toBe(false);
});

test("the smoke check finds a compaction line by its words, in the conversation only", () => {
  const line = (words: string) =>
    `<article><div><span class="sr-only">${words}</span><span aria-hidden="true"><span data-words>${words}</span></span></div></article>`;
  expect(
    compactionShown(
      page(conversation(line("Compacted the conversation"))),
      "Compacted the conversation",
    ),
  ).toBe(true);
  expect(
    compactionShown(
      page(conversation(line("Compacting the conversation"))),
      "Compacted the conversation",
    ),
  ).toBe(false);
  expect(
    compactionShown(page(line("Compacted the conversation")), "Compacted the conversation"),
  ).toBe(false);
});

test("the smoke check reads the machine picker's button, in the sidebar only", () => {
  const picker = '<button aria-label="Machine: Forge, Connected">Forge</button>';
  expect(chosenMachine(page(sidebar(picker)))).toBe("Forge, Connected");
  expect(chosenMachine(page(sidebar(button("Connected to forge"))))).toBeNull();
  expect(chosenMachine(page(picker))).toBeNull();
});

test("the smoke check reads the machines of the open menu, and no other item", () => {
  const item = (label: string) => `<div role="menuitem" aria-label="${label}">x</div>`;
  const items =
    item("Machine: This computer, Connected") +
    item("Machine: Forge, Connecting") +
    '<div role="menuitem">Add a connection…</div>';
  const open = page(`<div role="menu">${items}</div>`);
  expect(listedMachines(open)).toEqual(["This computer, Connected", "Forge, Connecting"]);
  expect(machineItem(open, "Forge")?.ariaLabel).toBe("Machine: Forge, Connecting");
  expect(machineItem(open, "For")).toBeNull();
  expect(listedMachines(page(items))).toEqual([]);
  expect(machineItem(page(items), "Forge")).toBeNull();
});

test("the smoke check finds a button by its whole text and a field by its label", () => {
  const form = page(
    '<button>Save as</button><button>Save</button><label for="n">Name</label><input id="n"><input id="h">',
  );
  document.body.append(form);
  expect(buttonWithText(form, "Save")?.textContent).toBe("Save");
  expect(buttonWithText(form, "Sav")).toBeNull();
  expect(fieldLabelled(form, "Name")?.id).toBe("n");
  expect(fieldLabelled(form, "Host")).toBeNull();
  form.remove();
});

test("the smoke check needs both chips and both hashes in a later reply", () => {
  const message =
    '<article aria-label="You">attachments<span role="group" aria-label="dot.png, ready"></span><span role="group" aria-label="hello.txt, ready"></span></article>';
  const reply = '<article aria-label="Fake agent"><div data-body>abc def</div></article>';
  const seen = (body: string) =>
    sentAttachments(page(`<section aria-label="Conversation">${body}</section>`), ["abc", "def"]);
  expect(seen(message + reply)).toBe(true);
  expect(seen(reply + message)).toBe(false);
  for (const part of ["abc", "def", "dot.png", "hello.txt", "attachments"]) {
    expect(seen((message + reply).replace(part, ""))).toBe(false);
  }
});

test("the dictation smoke check waits for Transcription even when models are listed", async () => {
  const root = page(
    '<div role="dialog" aria-labelledby="title"><h2 id="title">Dictation</h2>' +
      '<nav aria-label="Settings pages"><button>Dictation</button></nav>' +
      '<div role="radiogroup" aria-label="Model"><span role="radio"></span></div></div>',
  );
  document.body.append(root);
  vi.useFakeTimers();
  vi.stubGlobal("requestAnimationFrame", vi.fn());
  try {
    const done = vi.fn();
    const checking = checkDictation().then(done);
    await vi.advanceTimersByTimeAsync(30);
    expect(done).not.toHaveBeenCalled();
    root
      .querySelector('[role="dialog"]')!
      .insertAdjacentHTML("beforeend", "<section><h3>Transcription</h3></section>");
    await vi.advanceTimersByTimeAsync(20);
    expect(done).toHaveBeenCalledOnce();
    await checking;
  } finally {
    root.remove();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

test("only the selected session finishing satisfies the worktree smoke step", () => {
  const root = page(
    sidebar(`<button data-row-id="1" aria-label="${smokeLabel("Done")}"></button>
 <button data-row-id="2" aria-current="page" aria-label="${smokeLabel("Working")}"></button>`),
  );
  expect(completedWorktreeRow(root)).toBeUndefined();
  const second = root.querySelector('[data-row-id="2"]')!;
  second.setAttribute("aria-label", smokeLabel("Done"));
  expect(completedWorktreeRow(root)).toBe(second);
});

test("Windows smoke waits for the real add form and window controls", () => {
  const shell =
    sidebar("") +
    `<main aria-label="Main"><h1>Connect to a machine</h1>
 <p>Whaleshark on Windows works with servers on your other machines over SSH.</p>
 <label>Name<input></label><label>Host<input></label>
 <button disabled>Save</button><button>Cancel</button></main>
 <button aria-label="Minimise"></button><button aria-label="Maximise"></button><button aria-label="Close"></button>`;
  expect(shellRendered(page(shell), true)).toBe(true);
  expect(shellRendered(page(shell))).toBe(false);
  for (const token of [
    "Connect to a machine",
    "over SSH",
    "Host",
    "Name",
    "disabled",
    "Save",
    "Cancel",
    "Minimise",
    "Maximise",
    "Close",
  ])
    expect(shellRendered(page(shell.replace(token, "")), true)).toBe(false);
});

test("the smoke check opens Notifications and waits for four named choices without sending a test", async () => {
  const root = page(
    '<div role="dialog" aria-labelledby="title"><h2 id="title">Dictation</h2>' +
      '<nav aria-label="Settings pages"><button>Notifications</button></nav>' +
      '<button id="test">Send a test notification</button></div>',
  );
  document.body.append(root);
  vi.useFakeTimers();
  try {
    const send = vi.fn();
    root.querySelector("#test")!.addEventListener("click", send);
    root.querySelector("nav button")!.addEventListener("click", () => {
      root.querySelector("h2")!.textContent = "Notifications";
      for (const name of ["Question", "Approval", "Finished", "Other"]) {
        root
          .querySelector('[role="dialog"]')!
          .insertAdjacentHTML(
            "beforeend",
            `<span id="${name}">${name}</span><button role="combobox" aria-labelledby="${name}"></button>`,
          );
      }
    });
    const step = vi.fn();
    const done = vi.fn();
    const checking = checkNotifications(step).then(done);
    expect(step).toHaveBeenCalledExactlyOnceWith("Notifications");
    await vi.advanceTimersToNextTimerAsync();
    expect(done).not.toHaveBeenCalled();
    root.querySelector("#Other")!.textContent = "Failed";
    await vi.advanceTimersToNextTimerAsync();
    await checking;
    expect(send).not.toHaveBeenCalled();
  } finally {
    root.remove();
    vi.useRealTimers();
  }
});
