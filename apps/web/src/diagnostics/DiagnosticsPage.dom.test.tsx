import { act, screen, waitFor, within } from "@testing-library/react";
import { diagnosticsFeature, recordFeature, type DiagnosticsReport } from "@whaleshark/protocol";
import { afterEach, expect, test, vi } from "vite-plus/test";
import type { Desktop } from "../desktop";
import { ok, failed, type ConnectionStatus, type Outcome, type SourceState } from "../sessions";
import {
  createMockSource,
  createWorkspace,
  currentView,
  getHistory,
  openSettings,
  renderApp,
  sampleSettings,
  type MockSource,
} from "../test/app";
import { connectedState, fakeMachines, localSummary, sshState, sshSummary } from "../test/machines";
import { project, session } from "../test/sessions";
import { sampleDiagnostics } from "./sample-report";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

type Answer = (range: "day" | "week" | "update") => Promise<Outcome<DiagnosticsReport>>;
interface Computer {
  name: string;
  connection?: ConnectionStatus;
  keepRecord?: boolean;
  answer?: Answer;
  exported?: Outcome<{ text: string; hours: number }>;
}

const rename = session("s1", { title: "Rename the export button" });
const report = (
  change: Partial<DiagnosticsReport> = {},
  range: "day" | "week" | "update" = "week",
) => ({
  ...sampleDiagnostics(range, [rename], Date.now()),
  ...change,
});
const nothing = () => {
  const { columns } = report();
  return report({
    findings: [],
    things: [],
    turns: [],
    columns: columns.map(({ start }) => ({ start, parts: {} })),
  });
};
const answers =
  (value: DiagnosticsReport): Answer =>
  async () =>
    ok(value);

function connection(machine: string, change: object): ConnectionStatus {
  return {
    source: "server",
    live: true,
    tooOld: false,
    state: {
      state: "connected",
      machine,
      socket: machine,
      connection: 1,
      server: { name: "whaleshark", version: "1.0.0" },
      features: [recordFeature, diagnosticsFeature],
      protocol: 1,
    },
    ...change,
  } as ConnectionStatus;
}

/** The app with these computers, on the page. */
async function open(computers: readonly Computer[], desktop?: Desktop) {
  const sample = { projects: [project("p1")], sessions: [rename] };
  const sources = computers.map(({ answer, exported }) => {
    const source = createMockSource(sample);
    if (answer) source.diagnostics = vi.fn(({ range }) => answer(range));
    if (exported) source.exportRecord = vi.fn(async () => exported);
    return source;
  });
  const [here] = sources as [MockSource];
  const settings = computers.map(({ keepRecord = true }) => ({ ...sampleSettings, keepRecord }));
  const machines = computers.map(
    ({ name, connection }, index): SourceState["machines"][number] => ({
      id: index === 0 ? "local" : name,
      name,
      kind: index === 0 ? "local" : "ssh",
      active: true,
      connection: connection ?? sources[index]!.getConnection(),
      settings: settings[index]!,
      archivedCount: 0,
    }),
  );
  let state = { ...here.getState()!, machines };
  const told = new Set<Parameters<MockSource["subscribe"]>[0]>();
  const subscribe = here.subscribe.bind(here);
  here.getState = () => state;
  here.subscribe = (listener) => {
    const stop = subscribe(listener);
    told.add(listener);
    return () => {
      told.delete(listener);
      stop();
    };
  };
  const connect = (name: string, connection: ConnectionStatus) =>
    act(() => {
      state = {
        ...state,
        machines: state.machines.map((one) => (one.name === name ? { ...one, connection } : one)),
      };
      for (const tell of told)
        tell({ projects: [], sessions: [], removedProjects: [], removedSessions: [] });
    });
  here.forMachine = (id) => sources[machines.findIndex((machine) => machine.id === id)]!;
  const { user } = renderApp({
    source: here,
    ...(desktop && { desktop, workspace: createWorkspace(desktop) }),
  });
  await act(async () => openSettings("diagnostics"));
  const page = within(await screen.findByRole("group", { name: "Diagnostics" }));
  return { user, page, sources, connect };
}

const section = (page: ReturnType<typeof within>, name: string) =>
  within(page.getByRole("heading", { name }).closest("section")!);

test("it opens on all computers and 7 days, with what each one found", async () => {
  const [failure, slower] = report().findings;
  const steady = report().things.map(({ slower: _, ...thing }) => thing);
  const { page, sources, user } = await open([
    { name: "desk", answer: answers(report({ findings: [failure!], things: steady })) },
    { name: "shelf", answer: answers(report({ findings: [slower!], turns: [] })) },
  ]);
  expect(page.getByRole("combobox", { name: "Computer" }).textContent).toContain("All computers");
  expect(await page.findByText("Git push failed 6 times on desk")).toBeTruthy();
  expect(page.getByText("Starting a session takes 2.6 times as long on shelf")).toBeTruthy();
  for (const source of sources)
    expect(source.diagnostics).toHaveBeenCalledExactlyOnceWith({
      range: "week",
      zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
  expect(
    page.getByLabelText("Starting a session on shelf takes 2.6 times as long as before"),
  ).toBeTruthy();
  await user.click(page.getByRole("button", { name: "24 hours" }));
  await waitFor(() =>
    expect(sources[0]!.diagnostics).toHaveBeenLastCalledWith(
      expect.objectContaining({ range: "day" }),
    ),
  );
});

test("a clean day cannot clear the week while its report is loading", async () => {
  let give!: (outcome: Outcome<DiagnosticsReport>) => void;
  const { page, user } = await open([
    {
      name: "desk",
      answer: async (range) =>
        range === "day"
          ? ok(report({ findings: [] }, "day"))
          : new Promise((resolve) => (give = resolve)),
    },
  ]);
  await user.click(page.getByRole("button", { name: "24 hours" }));
  expect(await page.findByText("Nothing failed or was slow in the last 24 hours.")).toBeTruthy();
  await user.click(page.getByRole("button", { name: "7 days" }));
  expect(page.queryByText(/Nothing failed/)).toBeNull();
  expect(page.getByText("Reading the record…")).toBeTruthy();
  await act(async () => give(ok(report())));
  expect(page.getByText("Git push failed 6 times")).toBeTruthy();
});

test("what has arrived shows while a slow computer still reads", async () => {
  let give!: (outcome: Outcome<DiagnosticsReport>) => void;
  const { page } = await open([
    { name: "desk", answer: answers(report()) },
    { name: "shelf", answer: () => new Promise((resolve) => (give = resolve)) },
  ]);
  expect(await page.findByText("Git push failed 6 times on desk")).toBeTruthy();
  expect(page.getByText("Still reading shelf…")).toBeTruthy();
  await act(async () => give(ok(report({ turns: [] }))));
  expect(page.getByText("Git push failed 6 times on shelf")).toBeTruthy();
  expect(page.queryByText(/Still reading/)).toBeNull();
});

test("a computer that is away, too old, off or in trouble has one line, and the others show", async () => {
  const { page } = await open([
    { name: "desk", answer: answers(report()) },
    {
      name: "attic",
      connection: connection("attic", {
        live: false,
        state: { state: "unavailable", machine: "attic", socket: "attic", message: "Gone" },
      }),
    },
    {
      name: "cellar",
      connection: connection("cellar", {
        state: {
          state: "connected",
          machine: "cellar",
          socket: "cellar",
          connection: 1,
          server: { name: "whaleshark", version: "0.1.0" },
          features: [recordFeature],
          protocol: 1,
        },
      }),
    },
    { name: "shelf", keepRecord: false },
    { name: "barn", answer: async () => failed("The record could not be read.") },
    { name: "shed", answer: async () => failed("The record could not be read.") },
  ]);
  expect(await page.findByText("Git push failed 6 times on desk")).toBeTruthy();
  expect(page.getByText("attic is offline and left out.")).toBeTruthy();
  expect(
    page.getByText("cellar has an older server that cannot report this. Update it."),
  ).toBeTruthy();
  expect(page.getByText("The record is off on shelf.")).toBeTruthy();
  expect(
    page.getByText("barn and shed could not be read. The record could not be read."),
  ).toBeTruthy();
});

test.each([
  { names: ["cellar"], retry: false },
  { names: ["mars", "moon"], retry: false },
  { names: ["mars", "moon"], retry: true },
])(
  "updates only the older servers missing diagnostics, $names, retry $retry",
  async ({ names, retry }) => {
    const update = vi.fn(async () => ({ ok: true as const }));
    const desktop = {
      app: { version: "2.0.0" },
      instance: { kind: "default" },
      carriedServer: { version: "2.0.0" },
      machines: fakeMachines([
        localSummary(connectedState(1, "2.0.0")),
        ...[...names, "other"].map((name) =>
          sshSummary(name, name, sshState(name, connectedState(2)), {
            update: retry
              ? { state: "failed", asks: false, problem: `No room on ${name}.` }
              : { state: "older", asks: false },
          }),
        ),
      ]).part,
      setup: { jobs: async () => [], onProgress: () => () => {}, update },
    } as unknown as Desktop;
    const { page, user } = await open(
      [
        { name: "desk", answer: answers(report()) },
        ...names.map((name) => {
          const old = connection(name, {});
          if (old.source !== "server" || old.state.state !== "connected") throw new Error();
          return {
            name,
            connection: { ...old, state: { ...old.state, features: [recordFeature] } },
          };
        }),
        { name: "other", answer: answers(report()) },
      ],
      desktop,
    );
    if (names.length > 1)
      expect(
        page.getByText("mars and moon have an older server that cannot report this. Update them."),
      ).toBeTruthy();
    if (retry) {
      expect(page.queryByRole("button", { name: "Update all" })).toBeNull();
      for (const name of names) {
        expect(await page.findByText(`No room on ${name}.`)).toBeTruthy();
        await user.click(
          page.getByRole("button", { name: `Try again to update the server on ${name}` }),
        );
      }
    } else
      await user.click(
        await page.findByRole("button", {
          name: names.length === 1 ? "Update the server on cellar" : "Update all",
        }),
      );
    expect(update.mock.calls).toEqual(names.map((name) => [name]));
  },
);

test("nothing found, too little to compare and nothing recorded are three different things", async () => {
  const quiet = await open([{ name: "desk", answer: answers(report({ findings: [] })) }]);
  expect(
    await quiet.page.findByText("Nothing failed or was slow in the last 7 days."),
  ).toBeTruthy();
  expect(quiet.page.queryByRole("combobox", { name: "Computer" })).toBeNull();
  await quiet.user.click(quiet.page.getByRole("button", { name: "24 hours" }));
  expect(
    await quiet.page.findByText("Nothing failed or was slow in the last 24 hours."),
  ).toBeTruthy();
  await quiet.user.click(quiet.page.getByRole("button", { name: "Since the update" }));
  expect(await quiet.page.findByText("Nothing failed or was slow since the update.")).toBeTruthy();
  document.body.replaceChildren();

  const young = await open([
    { name: "desk", answer: answers(report({ findings: [], compared: false })) },
  ]);
  expect(
    await young.page.findByText("Nothing failed. There is too little to compare with yet."),
  ).toBeTruthy();
  document.body.replaceChildren();

  const empty = await open([{ name: "desk", answer: answers(nothing()) }]);
  expect(await empty.page.findByText("Nothing was recorded in this time.")).toBeTruthy();
  expect(empty.page.queryByRole("slider")).toBeNull();
  expect(empty.page.queryByRole("heading", { name: "Where the time went" })).toBeNull();
});

test("when the record is off, only that and the switch show, and nobody is asked", async () => {
  const { page, sources } = await open([
    { name: "desk", keepRecord: false, answer: answers(report()) },
  ]);
  expect(page.getByText("The record is off, so there is nothing to show.")).toBeTruthy();
  expect(page.queryByRole("button", { name: "Save to a file" })).toBeNull();
  expect(page.queryByRole("button", { name: "24 hours" })).toBeNull();
  expect(
    page
      .getByRole("switch", { name: "Keep a record of what happened" })
      .getAttribute("aria-checked"),
  ).toBe("false");
  expect(sources[0]!.diagnostics).not.toHaveBeenCalled();
});

test("one switch asks once before deleting the named records and leaves offline computers out", async () => {
  const { page, sources, user } = await open([
    { name: "desk", answer: answers(report()) },
    { name: "shelf", answer: answers(report()) },
    { name: "away", connection: connection("away", { live: false }) },
  ]);
  expect(page.getByText("What was slow or failed on your computers lately.")).toBeTruthy();
  expect(page.getByText("away is offline and left out.")).toBeTruthy();
  const help = page.getByText("How this works");
  await user.click(help);
  expect(help.closest("details")?.open).toBe(true);
  const writes = sources.map((source) => vi.spyOn(source, "updateSettings"));
  const toggle = page.getByRole("switch", { name: "Keep a record of what happened" });
  await user.click(toggle);
  const question = () =>
    within(
      screen.getByRole("dialog", {
        name: "Turn off recording and delete the record on desk and shelf?",
      }),
    );
  await user.click(question().getByText("Cancel"));
  for (const write of writes) expect(write).not.toHaveBeenCalled();
  await user.click(toggle);
  await user.click(question().getByText("Turn off and delete"));
  for (const write of writes.slice(0, 2))
    expect(write).toHaveBeenCalledExactlyOnceWith({ keepRecord: false });
  expect(writes[2]).not.toHaveBeenCalled();
});

test("a connection change closes the question before a new computer can lose its record", async () => {
  const { page, sources, user, connect } = await open([
    { name: "desk", answer: answers(report()) },
    { name: "mars", connection: connection("mars", { live: false }) },
    { name: "moon", connection: connection("moon", { live: false }) },
  ]);
  expect(page.getByText("mars and moon are offline and left out.")).toBeTruthy();
  await user.click(page.getByRole("switch", { name: "Keep a record of what happened" }));
  expect(screen.getByText("Turn off recording and delete the record on desk?")).toBeTruthy();
  connect("mars", sources[1]!.getConnection());
  expect(screen.queryByText("Turn off and delete")).toBeNull();
});

test("mixed records turn on together", async () => {
  const { page, sources, user } = await open([
    { name: "desk", answer: answers(report()) },
    { name: "mars", keepRecord: false },
    { name: "moon", keepRecord: false },
  ]);
  expect(page.getByText("The record is off on mars and moon.")).toBeTruthy();
  const writes = sources.map((source) => vi.spyOn(source, "updateSettings"));
  const toggle = page.getByRole("checkbox", { name: "Keep a record of what happened" });
  expect(toggle.getAttribute("aria-checked")).toBe("mixed");
  await user.click(toggle);
  for (const write of writes) expect(write).toHaveBeenCalledExactlyOnceWith({ keepRecord: true });
});

test("Ask an agent writes the facts into a new session, does not send them, and asks before it replaces a message", async () => {
  const first = await open([{ name: "desk", answer: answers(report()) }]);
  const start = vi.spyOn(first.sources[0]!, "startSession");
  const button = /Ask an agent: Git push failed 6 times/;
  await first.user.click(await first.page.findByRole("button", { name: button }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(currentView(getHistory())).toMatchObject({ kind: "new" });
  const box = await screen.findByRole("textbox", { name: /message/i });
  expect(box.textContent).toContain("Git push failed 6 times");
  expect(box.textContent).toContain("whaleshark record check --since 7d");

  await act(async () => openSettings("diagnostics"));
  const other = /Ask an agent: Starting a session/;
  await first.user.click(await screen.findByRole("button", { name: other }));
  const question = () =>
    screen.findByRole("dialog", { name: /Replace the message you were writing/ });
  await first.user.click(within(await question()).getByRole("button", { name: "Cancel" }));
  await first.user.keyboard("{Escape}");
  expect((await screen.findByRole("textbox", { name: /message/i })).textContent).toContain(
    "Git push failed 6 times",
  );
  await act(async () => openSettings("diagnostics"));
  await first.user.click(await screen.findByRole("button", { name: other }));
  await first.user.click(within(await question()).getByRole("button", { name: "Replace" }));
  await waitFor(() =>
    expect(screen.getByRole("textbox", { name: /message/i }).textContent).toContain(
      "Starting a session takes 2.6 times as long",
    ),
  );
  expect(start).not.toHaveBeenCalled();
  await act(async () => openSettings("diagnostics"));
  expect(screen.queryByRole("dialog", { name: /Replace the message you were writing/ })).toBeNull();
  await screen.findByRole("group", { name: "Diagnostics" });
});

test("a long turn shows its steps and opens its session, and a session that is gone says so", async () => {
  const [turn] = report().turns;
  const { page, user } = await open([
    {
      name: "desk",
      answer: answers(report({ turns: [turn!, { ...turn!, session: "gone", ms: 1000 }] })),
    },
  ]);
  const gone = await page.findByRole("button", { name: /A deleted session/ });
  await user.click(gone);
  expect(page.queryByRole("button", { name: "Open the session" })).toBeNull();
  await user.click(gone);
  const known = page.getByRole("button", { name: /Rename the export button/ });
  expect(within(known).getByRole("img").getAttribute("aria-label")).toContain("Tests 14 min 30 s");
  await user.click(known);
  expect(known.getAttribute("aria-expanded")).toBe("true");
  expect(page.getByText("Reading files")).toBeTruthy();
  await user.click(page.getByRole("button", { name: "Open the session" }));
  await waitFor(() =>
    expect(currentView(getHistory())).toMatchObject({ kind: "session", id: "s1" }),
  );
});

test("the columns are read with the keyboard and as a table", async () => {
  const { page, user } = await open([{ name: "desk", answer: answers(report()) }]);
  const chart = await page.findByRole("slider", { name: "Time by day" });
  const told = () => chart.getAttribute("aria-valuetext")!;
  const today = told();
  expect(today).toMatch(/The agent itself 1 h 14 min, Tests 30 min/);
  act(() => chart.focus());
  await user.keyboard("{ArrowLeft}");
  expect(told()).not.toBe(today);
  await user.keyboard("{Home}{ArrowRight}{ArrowRight}{ArrowRight}");
  expect(told()).toMatch(/: Nothing$/);
  await user.keyboard("{End}");
  expect(told()).toBe(today);
  await user.keyboard("{Escape}");
  expect(screen.getByRole("group", { name: "Diagnostics" })).toBeTruthy();
  const table = page.getByRole("table", { name: "Where the time went" });
  expect(within(table).getAllByRole("row")).toHaveLength(8);
  expect(
    section(page, "How long things take").getByText(/1 in 20 takes longer than this/),
  ).toBeTruthy();
});

test("Save to a file joins the records and names the computers that are left out", async () => {
  let saved: Blob | undefined;
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  vi.stubGlobal(
    "URL",
    Object.assign(URL, {
      createObjectURL: (blob: Blob) => ((saved = blob), "blob:record"),
      revokeObjectURL: () => {},
    }),
  );
  const file = (name: string) =>
    ok({ text: `{"whaleshark":"record","of":"${name}"}\n`, hours: 168 });
  const { page, user, sources } = await open([
    { name: "desk", answer: answers(report()), exported: file("a") },
    { name: "shelf", answer: answers(report()), exported: file("b") },
    { name: "attic", connection: connection("attic", { live: false }) },
    { name: "moon", keepRecord: false },
  ]);
  await user.click(page.getByRole("button", { name: "24 hours" }));
  await user.click(page.getByRole("combobox", { name: "Computer" }));
  await user.click(await screen.findByRole("option", { name: "moon" }));
  expect(page.getByRole("button", { name: "24 hours", pressed: true })).toBeTruthy();
  await user.click(page.getByRole("button", { name: "7 days" }));
  await user.click(page.getByRole("button", { name: "Save to a file" }));
  expect(await page.findByText("The file is without attic, which could not be read.")).toBeTruthy();
  expect(click).toHaveBeenCalledOnce();
  expect(await saved!.text()).toBe(
    '{"whaleshark":"record","of":"a"}\n{"whaleshark":"record","of":"b"}\n',
  );
  expect(sources[0]!.exportRecord).toHaveBeenCalledWith(168);
});

test("a receiver is set, tested and removed on one computer, and its key is not shown again", async () => {
  const { page, user, sources } = await open([
    { name: "desk", answer: answers(report()) },
    { name: "shelf", answer: answers(report()) },
  ]);
  const shelf = sources[1]!;
  const set = vi.spyOn(shelf, "setRecordReceiver");
  const tested = vi
    .spyOn(shelf, "testRecordReceiver")
    .mockResolvedValueOnce(failed("The receiver refused the key."));
  const row = () =>
    within(
      page
        .getByText("Send the record of shelf to a receiver")
        .closest<HTMLElement>("[data-setting-name]")!,
    );
  const edit = async (button: string) => {
    await user.click(await row().findByRole("button", { name: button }));
    return within(await screen.findByRole("dialog", { name: "Send the record of shelf" }));
  };
  const address = "https://telemetry.example.org";

  let dialog = await edit("Set up…");
  const save = () => dialog.getByRole<HTMLButtonElement>("button", { name: "Save" });
  const press = (name: string) => user.click(dialog.getByRole("button", { name }));
  expect(save().disabled).toBe(true);
  await user.type(dialog.getByLabelText("Address"), "http://telemetry.example.org");
  expect(dialog.getByRole("alert").textContent).toContain("Use HTTPS");
  expect(save().disabled).toBe(true);
  await user.clear(dialog.getByLabelText("Address"));
  await user.type(dialog.getByLabelText("Address"), address);
  await user.type(dialog.getByLabelText("Key"), "made-up-key");
  await press("Test");
  expect(await dialog.findByText("The receiver refused the key.")).toBeTruthy();
  await press("Test");
  expect(await dialog.findByText("The receiver answered.")).toBeTruthy();
  expect(tested).toHaveBeenLastCalledWith({ address, key: "made-up-key" });
  expect(set).not.toHaveBeenCalled();
  await press("Save");
  expect(await row().findByText(`Sent to ${address}`)).toBeTruthy();
  expect(set).toHaveBeenCalledExactlyOnceWith({ address, key: "made-up-key" });
  expect(page.getAllByRole("button", { name: "Set up…" })).toHaveLength(1);

  dialog = await edit("Edit…");
  expect(dialog.getByLabelText<HTMLInputElement>("Key").value).toBe("");
  await press("Save");
  await waitFor(() => expect(set).toHaveBeenLastCalledWith({ address }));
  dialog = await edit("Edit…");
  await press("Remove key");
  await press("Save");
  await waitFor(() => expect(set).toHaveBeenLastCalledWith({ address, key: null }));
  dialog = await edit("Edit…");
  await press("Stop sending");
  expect(await row().findByRole("button", { name: "Set up…" })).toBeTruthy();
});

test.each([true, false])(
  "receiver setup survives disconnect and reconnect with recording %s",
  async (keepRecord) => {
    const { page, user, sources, connect } = await open([
      { name: "shelf", keepRecord, answer: answers(report()) },
      ...(keepRecord ? [{ name: "desk", answer: answers(report()) }] : []),
    ]);
    const name = keepRecord
      ? "Send the record of shelf to a receiver"
      : "Send the record to a receiver";
    const row = within(page.getByText(name).closest<HTMLElement>("[data-setting-name]")!);
    await user.click(await row.findByRole("button", { name: "Set up…" }));
    const address = "https://telemetry.example.org";
    await user.type(await screen.findByLabelText("Address"), address);
    await user.type(screen.getByLabelText("Key"), "made-up-key");
    connect("shelf", connection("shelf", { live: false }));
    expect(page.queryByText(name)).toBeNull();
    expect(screen.getByLabelText<HTMLInputElement>("Address").value).toBe(address);
    expect(screen.getByLabelText<HTMLInputElement>("Key").value).toBe("made-up-key");
    connect("shelf", sources[0]!.getConnection());
    const set = vi.spyOn(sources[0]!, "setRecordReceiver");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(set).toHaveBeenCalledExactlyOnceWith({ address, key: "made-up-key" });
    expect(
      await page.findByText(
        keepRecord ? `Sent to ${address}` : `Nothing is sent to ${address} while the record is off`,
      ),
    ).toBeTruthy();
  },
);

test("the receiver says what is wrong, and is left out where the server is too old", async () => {
  const { page, sources, user } = await open([
    { name: "desk", answer: answers(report()) },
    { name: "cellar", connection: connection("cellar", {}) },
  ]);
  expect(await page.findByText("Send the record of desk to a receiver")).toBeTruthy();
  expect(page.queryByText("Send the record of cellar to a receiver")).toBeNull();
  sources[0]!.recordReceiver = async () =>
    ok({
      address: "http://localhost:4318",
      keySet: false,
      problem: "The receiver could not be reached.",
    });
  await user.click(await page.findByRole("button", { name: "Set up…" }));
  await user.click(await screen.findByRole("button", { name: "Cancel" }));
  expect(await page.findByText("The receiver could not be reached.")).toBeTruthy();
});
