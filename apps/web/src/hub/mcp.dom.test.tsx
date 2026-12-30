import {
  hubFeature,
  hubMcpFeature,
  mcpCommandStartupFeature,
  otherComputersFeature,
  type HubState,
  type McpDefinition,
  type McpServer,
  type Params,
} from "@whaleshark/protocol";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { beforeEach, expect, test } from "vite-plus/test";
import { ownKept } from "../saved-settings";
import { MachinesProvider } from "../machines";
import { SourceProvider } from "../sessions";
import { chooseScope } from "../settings";
import { agent, flush, machine } from "../test/server";
import { HubProvider, RunsOnHub } from "./index";
import { openSettings, setWindowSize } from "../test/app";
import { openPage } from "../test/hub-app";
import { idOf, type Computer } from "../test/hub";

beforeEach(() => localStorage.clear());

const withMcp = [hubFeature, hubMcpFeature, otherComputersFeature];
const tickets: McpDefinition = {
  name: "tickets",
  enabled: true,
  transport: {
    kind: "http",
    url: "https://tickets.example/mcp",
    headers: {},
    secretHeaders: ["authorization"],
    auth: "none",
  },
};
const notes: McpDefinition = {
  name: "notes",
  enabled: true,
  transport: { kind: "command", command: "notes-mcp", args: [], env: {}, secretEnv: [] },
};

function server(id: string, given: McpDefinition, status = "ok"): McpServer {
  const { transport } = given;
  const mark = (name: string) => ({ name, set: status === "ok" });
  return {
    ...given,
    id,
    createdAt: 1,
    updatedAt: 1,
    status,
    transport:
      transport.kind === "command"
        ? { ...transport, secretEnv: transport.secretEnv.map(mark) }
        : { ...transport, secretHeaders: transport.secretHeaders.map(mark) },
  } as McpServer;
}

/** Gives a computer a list of MCP servers, and answers as its server does. */
function serve(computer: Computer, servers: McpServer[] = [], features = withMcp) {
  let seq = 1;
  const directory = () => ({ servers, switches: [] });
  function publish(next: McpServer[]) {
    servers = next;
    computer.emit({
      name: "directory.changed",
      data: {
        epoch: "e1",
        previous: seq,
        seq: ++seq,
        entities: [{ kind: "mcp", id: "machine", seq, data: directory() }],
      },
    } as never);
  }
  const shared = () => computer.hub().mcp ?? [];
  const here = () => computer.hub().mcpHere!;
  Object.assign(computer.answers, {
    "agents.list": () => ({
      agents: [{ ...agent("fake", "Fake agent"), capabilities: { relayedServers: true } }],
    }),
    "directory.subscribe": () => ({
      epoch: "e1",
      seq,
      reset: true,
      entities: [machine(computer.name, 1), { kind: "mcp", id: "machine", seq, data: directory() }],
    }),
    "hub.mcpAdd": ({ computers, moved: _, ...given }: Params<"hub.mcpAdd">) => {
      const added = server(given.name, given, "needs-secret");
      publish([...servers, added]);
      computer.tell({ mcp: [...shared(), { server: added.id, computers, uses: [] }] });
      return { server: added };
    },
    "hub.mcpShare": ({ server: id, computers }: Params<"hub.mcpShare">) => {
      const uses = shared().find((one) => one.server === id)?.uses ?? [];
      const others = shared().filter((one) => one.server !== id);
      computer.tell({ mcp: [...others, { server: id, computers, uses }] });
      return {};
    },
    "hub.mcpKeep": ({ server: id }: Params<"hub.mcpKeep">) => {
      const { mcp, mcpBefore } = computer.hub();
      computer.tell({
        ...(mcp && { mcp: mcp.filter((one) => one.server !== id) }),
        ...(mcpBefore && { mcpBefore: mcpBefore.filter((one) => one !== id) }),
      });
      return {};
    },
    "hub.mcpLeaveOut": ({ out, ...given }: Params<"hub.mcpLeaveOut">) => {
      const rest = here().out.filter(
        (one) => JSON.stringify(one) !== JSON.stringify(given),
      ) as NonNullable<HubState["mcpHere"]>["out"];
      computer.tell({ mcpHere: { ...here(), out: out ? [...rest, given as never] : rest } });
      return {};
    },
    "hub.mcpMove": ({ server: id, to }: Params<"hub.mcpMove">) => {
      const rest = here().moved.filter((one) => one.server !== id);
      computer.tell({
        mcpHere: {
          ...here(),
          moved: to === null ? rest : [...rest, { server: id, to, done: false }],
        },
      });
      return {};
    },
  });
  computer.connect(features);
}

const emptyHere = { state: "open", servers: [], out: [], moved: [] };

/** Shelf is the hub, and Desk and Lamp joined it. */
async function openMcp({
  on = "Desk",
  shelf = [server("t1", tickets)],
  desk = [] as McpServer[],
  lamp = [] as McpServer[],
  mcp = [{ server: "t1", computers: null, uses: [] }] as HubState["mcp"],
  hubFeatures = withMcp,
} = {}) {
  chooseScope(null);
  const opened = await openPage("mcp", "MCP servers", ["Shelf", "Desk", "Lamp"], (computers) => {
    serve(computers[0]!, shelf, hubFeatures);
    serve(computers[1]!, desk);
    serve(computers[2]!, lamp);
  });
  const [hub, ...others] = opened.computers;
  await act(async () => {
    ownKept.write("hub.computer", idOf(1), { at: 5, count: 0, by: "another-device" });
    await opened.workspace.hub!.choose(idOf(1));
    await flush();
  });
  await act(async () => {
    hub!.tell({ mcp });
    for (const one of others) one.tell({ mcpHere: emptyHere });
    chooseScope(opened.computers.find(({ name }) => name === on)!.connection);
    await flush();
  });
  return { ...opened, shelf: hub!, desk: others[0]!, lamp: others[1]! };
}

const row = (name: string) => within(screen.getByRole("group", { name }));
const unfold = (user: UserEvent, name: string) =>
  user.click(row(name).getAllByRole("button", { expanded: false })[0]!);
const dialog = async (name: string | RegExp) => within(await screen.findByRole("dialog", { name }));

test("the computers page opens the hub's MCP servers", async () => {
  const { user } = await openMcp();
  act(() => openSettings("hub-computers"));
  await user.click(await screen.findByRole("button", { name: "MCP servers on the hub" }));
  expect(await screen.findByText("They run on Shelf, for all your computers.")).toBeTruthy();
});

test.each([
  [1920, 1080],
  [2560, 1440],
  [3840, 2160],
])(
  "MCP settings show the hub and local servers in the main area at %i × %i",
  async (width, height) => {
    const { desk } = await openMcp({ desk: [server("n1", notes)] });
    act(() => setWindowSize(width, height));
    const main = within(screen.getByRole("main"));
    const page = within(main.getByRole("group", { name: "MCP servers" }));
    expect(page.getByRole("heading", { name: "MCP servers" })).toBeTruthy();
    expect(page.getByRole("navigation", { name: "Settings pages" })).toBeTruthy();
    expect(page.getByRole("button", { name: "Add a server" })).toBeTruthy();
    expect(page.getByRole("button", { name: "Move all to the hub" })).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Applies to" })).toBeNull();
    expect(screen.getByText("They run on Shelf, for all your computers.")).toBeTruthy();
    expect(screen.getByText("How this works")).toBeTruthy();
    expect(screen.getByText("Only on one computer")).toBeTruthy();
    expect(row("tickets").getByText("For other computers too")).toBeTruthy();
    expect(
      within(screen.getByRole("region", { name: "Desk" })).getByRole("group", { name: "notes" }),
    ).toBeTruthy();
    expect(desk.of("hub.mcpLeaveOut")).toEqual([]);
  },
);

test("leaves a server of the hub out here, or for one agent", async () => {
  const { user, desk } = await openMcp();
  await user.click(screen.getByRole("button", { name: "Use on Desk" }));
  await screen.findByRole("group", { name: "hub-tickets" });
  await unfold(user, "hub-tickets");
  await user.click(row("hub-tickets").getByText("Choose by folder or agent"));
  const choice = within(
    await screen.findByRole("group", { name: "hub-tickets for agent Fake agent" }),
  );
  await user.click(choice.getByRole("button", { name: "Off" }));
  await user.click(row("hub-tickets").getByRole("switch", { name: "Use hub-tickets on Desk" }));
  expect(desk.of("hub.mcpLeaveOut")).toEqual([
    { server: "t1", scope: "agent", id: "fake", out: true },
    { server: "t1", scope: "computer", out: true },
  ]);
  const use = row("hub-tickets").getByRole("switch", { name: "Use hub-tickets on Desk" });
  await waitFor(() => expect(use.getAttribute("aria-checked")).toBe("false"));
});

test("chooses which computers may use a server, and shows which one did and when", async () => {
  const { user, shelf } = await openMcp({
    on: "Shelf",
    mcp: [{ server: "t1", computers: null, uses: [{ computer: idOf(3), at: Date.now() }] }],
  });
  await screen.findByRole("group", { name: "tickets" });
  expect(row("tickets").getByText("For other computers too")).toBeTruthy();
  await unfold(user, "tickets");
  expect(row("Last used").getByText("Lamp · just now")).toBeTruthy();
  await user.click(row("tickets").getByRole("button", { name: "Chosen ones" }));
  await user.click(await row("tickets").findByRole("checkbox", { name: "Lamp" }));
  expect(shelf.of("hub.mcpShare")).toEqual([
    { server: "t1", computers: [idOf(2), idOf(3)], by: ownKept.app() },
    { server: "t1", computers: [idOf(2)], by: ownKept.app() },
  ]);
});

test("a server that is not for this computer is not shown there", async () => {
  const { user } = await openMcp({ mcp: [{ server: "t1", computers: [idOf(3)], uses: [] }] });
  await user.click(screen.getByRole("button", { name: "Use on Desk" }));
  expect(await screen.findByText("No servers on the hub for Desk yet.")).toBeTruthy();
  expect(screen.queryByRole("group", { name: "hub-tickets" })).toBeNull();
});

test("a startup choice belongs only to a local command on a supporting computer", async () => {
  const { user, shelf } = await openMcp({
    shelf: [],
    mcp: [],
    hubFeatures: [...withMcp, mcpCommandStartupFeature],
  });
  await user.click(await screen.findByRole("button", { name: "Add a server" }));
  const add = await dialog("Add server");
  await user.click(add.getByText("More"));
  const startup = () => add.queryByRole("switch", { name: "Start with every session" });
  expect(startup()).toBeNull();
  await user.click(add.getByRole("radio", { name: "Only on Shelf" }));
  await user.click(startup()!);
  expect(startup()?.getAttribute("aria-checked")).toBe("true");
  await user.click(add.getByRole("radio", { name: "Only on Desk" }));
  expect(startup()).toBeNull();
  await user.click(add.getByRole("radio", { name: /^On the hub/ }));
  expect(startup()).toBeNull();
  await user.type(add.getByLabelText("Server name"), "notes");
  await user.type(add.getByLabelText("Command"), "notes-mcp");
  await user.click(add.getByRole("button", { name: "Review" }));
  await user.click(add.getByRole("button", { name: "Confirm and save" }));
  await waitFor(() => expect(shelf.of("hub.mcpAdd")).toHaveLength(1));
  expect(JSON.stringify(shelf.of("hub.mcpAdd"))).not.toContain("startWithSession");
});

test("both kinds start on the hub with local choices behind More", async () => {
  const { user, shelf } = await openMcp({ mcp: [], shelf: [] });
  await user.click(await screen.findByRole("button", { name: "Add a server" }));
  const add = await dialog("Add server");
  expect(screen.queryByText("Only on one computer")).toBeNull();
  expect(add.getByText("More").parentElement?.hasAttribute("open")).toBe(false);
  await user.click(add.getByText("More"));
  const isOn = (name: string | RegExp) =>
    add.getByRole("radio", { name }).getAttribute("aria-checked");
  expect(isOn("Only on Desk")).toBe("false");
  await user.click(add.getByRole("button", { name: "HTTP" }));
  expect(isOn(/^On the hub/)).toBe("true");
  expect(add.getByText(/The hub, Shelf, sees what agents send/)).toBeTruthy();
  await user.type(add.getByLabelText("Server name"), "tickets");
  await user.type(add.getByLabelText("URL"), "https://tickets.example/mcp");
  await user.click(add.getByRole("button", { name: "Add secret header" }));
  await user.type(add.getByLabelText("Header 1 name"), "Token");
  await user.click(add.getByRole("button", { name: "Review" }));
  await user.click(add.getByRole("button", { name: "Confirm and save" }));
  await waitFor(() => expect(shelf.of("hub.mcpAdd")).toHaveLength(1));
  expect(shelf.of("hub.mcpAdd")[0]).toMatchObject({
    name: "tickets",
    enabled: true,
    computers: null,
  });
  expect(await screen.findByRole("group", { name: "tickets" })).toBeTruthy();
  expect(await screen.findByText("Added on the hub. Switched on.")).toBeTruthy();
});

test("says with whose rights a program runs on the hub, and limits the name there", async () => {
  const { user, shelf } = await openMcp({ mcp: [], shelf: [] });
  await user.click(await screen.findByRole("button", { name: "Add a server" }));
  const add = await dialog("Add server");
  await user.click(add.getByText("More"));
  expect(add.getByText(/with the rights of your account there/)).toBeTruthy();
  await user.type(add.getByLabelText("Server name"), "a".repeat(29));
  await user.type(add.getByLabelText("Command"), "notes-mcp");
  await user.click(add.getByRole("button", { name: "Review" }));
  expect(add.getByText("Use at most 28 characters on the hub.")).toBeTruthy();
  expect(shelf.of("hub.mcpAdd")).toEqual([]);
});

test("moves a server to the hub without its key, and offers to remove the old one after", async () => {
  const { user, shelf, desk } = await openMcp({
    mcp: [],
    shelf: [],
    desk: [server("own", tickets)],
  });
  await screen.findByRole("group", { name: "tickets" });
  await unfold(user, "tickets");
  await user.click(row("tickets").getByRole("button", { name: "Move tickets to the hub" }));
  const move = await dialog("Move tickets to the hub?");
  expect(move.getByText("Its key does not move. Enter it again there.")).toBeTruthy();
  await user.click(move.getByRole("button", { name: "Move" }));
  await waitFor(() =>
    expect(desk.of("hub.mcpMove")).toEqual([
      { server: "own", to: "tickets", ifUnchanged: tickets },
    ]),
  );
  expect(shelf.of("hub.mcpAdd")).toEqual([
    { ...tickets, computers: null, moved: true, by: ownKept.app() },
  ]);
  expect(await screen.findByText(/It stays on here until the one on the hub works/)).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Use on Desk" }));
  await screen.findByRole("group", { name: "hub-tickets" });
  expect(row("hub-tickets").getByText("Needs a key")).toBeTruthy();
  await act(async () =>
    desk.tell({
      mcpHere: { ...emptyHere, moved: [{ server: "own", to: "tickets", done: true }] },
    }),
  );
  const original = within(screen.getByRole("region", { name: "Desk" }));
  expect(original.getByText(/^Off here, because it runs on the hub now/)).toBeTruthy();
  expect(original.getByRole("button", { name: "Remove tickets here" })).toBeTruthy();
});

test("a refused move says why and keeps the server", async () => {
  const { user, shelf, desk } = await openMcp({
    desk: [server("own", tickets)],
    shelf: [],
    mcp: [],
  });
  shelf.answers["hub.mcpAdd"] = undefined!;
  await unfold(user, "tickets");
  await user.click(row("tickets").getByRole("button", { name: "Move tickets to the hub" }));
  const move = await dialog("Move tickets to the hub?");
  await user.click(move.getByRole("button", { name: "Move" }));
  expect((await move.findByRole("alert")).textContent).toContain("No hub.mcpAdd");
  expect(desk.of("hub.mcpMove")).toEqual([]);
});

test("the key is added on the hub, which the button opens", async () => {
  const { user } = await openMcp({ shelf: [server("t1", tickets, "needs-secret")] });
  await user.click(screen.getByRole("button", { name: "Use on Desk" }));
  await screen.findByRole("group", { name: "hub-tickets" });
  const target = row("tickets").getByRole("button", { expanded: false });
  await user.click(
    row("hub-tickets").getByRole("button", { name: "Add the key on Shelf for tickets" }),
  );
  expect(document.activeElement).toBe(target);
  expect(target.getAttribute("aria-expanded")).toBe("true");
  expect(await screen.findByRole("button", { name: "Add the key for tickets" })).toBeTruthy();
});

test("a name that this computer has itself keeps the hub's server out, with the reason", async () => {
  const { user } = await openMcp({ desk: [server("own", { ...notes, name: "hub-tickets" })] });
  await user.click(screen.getByRole("button", { name: "Use on Desk" }));
  const hub = within(await screen.findByRole("region", { name: "Use on Desk" }));
  expect(hub.getByText(/a server of Desk itself has or had the name hub-tickets/)).toBeTruthy();
});

test("an earlier version on the hub says that it is too old and no way to add there", async () => {
  const { user } = await openMcp({
    hubFeatures: [hubFeature, otherComputersFeature],
    mcp: undefined,
  });
  await unfold(user, "tickets");
  for (const name of ["Edit tickets", "Remove tickets"])
    expect(row("tickets").getByRole<HTMLButtonElement>("button", { name }).disabled).toBe(false);
  expect(
    await screen.findByText("The server on Shelf is too old to run MCP servers on the hub."),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Add a server" })).toBeNull();
});

test("a completed move keeps the local copy out of the preview before confirming the hub", async () => {
  const { user, computers } = await openPage("mcp", "MCP servers", ["Desk"], ([desk]) => {
    serve(desk!);
    desk!.answers["directory.subscribe"] = () => ({
      epoch: "e1",
      seq: 3,
      reset: true,
      entities: [
        machine("Desk", 1),
        { kind: "project", id: "p", seq: 2, data: { name: "Shop", path: "/shop" } },
        {
          kind: "mcp",
          id: "machine",
          seq: 3,
          data: {
            servers: [server("own", { ...notes, enabled: false })],
            switches: [{ server: "own", scope: "project", id: "p", on: true }],
          },
        },
      ],
    });
  });
  const desk = computers[0]!;
  await act(async () => {
    chooseScope(desk.connection);
    desk.tell({ hub: idOf(2), mcpHere: emptyHere });
  });
  await screen.findByRole("group", { name: "notes" });
  await unfold(user, "notes");
  await user.click(row("notes").getByText(/Choose by folder or agent/));
  await user.click(row("notes").getByText("Which agents get it"));
  const preview = row("notes").getByText("Which agents get it").closest("details")!;
  expect(preview.textContent).toContain("Fake agent");
  await act(async () => desk.tell({ mcpHere: { ...emptyHere, review: ["own"] } }));
  expect(row("notes").getByText(/Review the copy on the hub/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Move notes to the hub" })).toBeNull();
  await act(async () =>
    desk.tell({ mcpHere: { ...emptyHere, moved: [{ server: "own", to: "n1", done: true }] } }),
  );
  expect(preview.textContent).toContain("None");
  await act(async () => desk.tell({ mcpHere: { ...emptyHere, suppressed: ["own"] } }));
  expect(preview.textContent).toContain("None");
});

test("without the hub the page shows what this computer last heard", async () => {
  const { shelf, desk } = await openMcp();
  await act(async () => {
    shelf.disconnect();
    desk.tell({
      mcpHere: { ...emptyHere, servers: [{ id: "t1", name: "tickets", status: "ok" }] },
    });
    await flush();
  });
  expect(screen.queryByRole("button", { name: "Add a server" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Import" })).toBeNull();
  expect(screen.getByText(/^This app is not connected to Shelf, which is the hub/)).toBeTruthy();
  expect(screen.getByText("tickets")).toBeTruthy();
  expect(row("hub-tickets").getByRole("switch", { name: "Use hub-tickets on Desk" })).toBeTruthy();
});

test("names the servers that ran on a computer while it was the hub", async () => {
  const { user, desk } = await openMcp({ desk: [server("n1", notes)] });
  await act(async () => desk.tell({ mcpBefore: ["n1"] }));
  expect(
    await screen.findByText(/^notes ran on the hub for your other computers and is only for Desk/),
  ).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "OK" }));
  await waitFor(() => expect(desk.of("hub.mcpKeep")).toEqual([{ server: "n1" }]));
  await waitFor(() => expect(screen.queryByText(/^notes ran on the hub/)).toBeNull());
});

test("the question about a tool says that its server runs on the hub, and never of an own one", async () => {
  const { workspace, desk } = await openMcp();
  const heard = { id: "t1", name: "tickets", status: "ok" };
  await act(async () => desk.tell({ mcpHere: { ...emptyHere, servers: [heard] } }));
  const { container } = render(
    <MachinesProvider store={workspace.store}>
      <HubProvider value={workspace.hub}>
        <SourceProvider source={workspace.source.forMachine!(desk.connection)}>
          <RunsOnHub tool="mcp__hub-tickets__look_up" />
        </SourceProvider>
      </HubProvider>
    </MachinesProvider>,
  );
  expect(container.textContent).toBe(
    "The MCP server hub-tickets runs on the hub, Shelf. It gets what is below.",
  );
  await act(async () =>
    desk.tell({ mcpHere: { ...emptyHere, servers: [{ ...heard, taken: true }] } }),
  );
  expect(container.textContent).toBe("");
});

test("moves all only after confirmation and leaves the originals", async () => {
  const { user, shelf, desk, lamp } = await openMcp({
    shelf: [],
    mcp: [],
    desk: [server("a", notes)],
    lamp: [server("a", tickets)],
  });
  const all = screen.getByRole("button", { name: "Move all to the hub" });
  await user.click(all);
  const first = await dialog("Move to Shelf?");
  expect(first.getByText("notes · Desk")).toBeTruthy();
  await user.click(first.getByRole("button", { name: "Cancel" }));
  expect(shelf.of("hub.mcpAdd")).toEqual([]);
  await user.click(all);
  await user.click((await dialog("Move to Shelf?")).getByRole("button", { name: "Move" }));
  await waitFor(() =>
    expect(desk.of("hub.mcpMove")).toEqual([{ server: "a", to: "notes", ifUnchanged: notes }]),
  );
  await waitFor(() =>
    expect(lamp.of("hub.mcpMove")).toEqual([{ server: "a", to: "tickets", ifUnchanged: tickets }]),
  );
  expect(desk.of("mcp.remove")).toEqual([]);
});

test.each([false, true])(
  "a resumed local program goes only to Desk (full hub %s)",
  async (full) => {
    const servers = Array.from({ length: 50 }, (_, i) =>
      server("s" + i, { ...notes, name: "docs" + i }),
    );
    const { user, shelf, desk } = await openMcp(
      full
        ? {
            shelf: servers,
            mcp: servers.map((one) => ({ server: one.id, computers: null, uses: [] })),
          }
        : {},
    );

    desk.answers["mcp.add"] = () => ({ server: server("added", { ...notes, enabled: false }) });
    await user.click(screen.getByRole("button", { name: "Add a server" }));
    const add = await dialog("Add server");
    if (full)
      expect(add.getByRole<HTMLButtonElement>("button", { name: "Review" }).disabled).toBe(true);
    await user.click(add.getByText("More"));
    await user.click(add.getByRole("radio", { name: "Only on Desk" }));
    await user.type(add.getByLabelText("Server name"), "notes");
    await user.type(add.getByLabelText("Command"), "notes-mcp");
    await user.click(add.getByRole("button", { name: "Cancel" }));
    await user.click(await screen.findByRole("button", { name: "Add a server" }));
    const resumed = await dialog("Add server");
    expect(resumed.getByLabelText<HTMLInputElement>("Command").value).toBe("notes-mcp");
    await user.click(resumed.getByRole("button", { name: "Review" }));
    await user.click(resumed.getByRole("button", { name: "Confirm and save" }));
    await waitFor(() => expect(desk.of("mcp.add")).toHaveLength(1));
    expect(desk.of("mcp.add")[0]).toMatchObject({ enabled: false });
    expect(
      await screen.findByText("Added only on Desk. Turn it on before agents can use it."),
    ).toBeTruthy();
    expect(shelf.of("hub.mcpAdd")).toEqual([]);
  },
);

test.each([true, false])(
  "import scans only the hub and reports whether sharing worked (%s)",
  async (shared) => {
    const { user, shelf, desk } = await openMcp();
    if (!shared) shelf.answers["hub.mcpShare"] = undefined!;
    shelf.answers["mcp.scanImports"] = () => ({
      found: [
        {
          id: "a",
          agent: "fake",
          file: "settings.json",
          name: "notes",
          transport: notes.transport,
        },
      ],
    });
    shelf.answers["mcp.importServers"] = () => ({
      servers: [{ id: "a", server: server("n1", { ...notes, enabled: false }) }],
    });
    await user.click(screen.getByRole("button", { name: "Import" }));
    await user.click(await screen.findByRole("menuitem", { name: "From an agent…" }));
    await waitFor(() => expect(shelf.of("mcp.scanImports")).toHaveLength(1));
    expect(desk.of("mcp.scanImports")).toEqual([]);
    const scan = await dialog("Import from an agent");
    await user.click(await scan.findByRole("checkbox"));
    await user.click(scan.getByRole("button", { name: "Review" }));
    await user.click(scan.getByRole("button", { name: "Confirm import" }));
    await waitFor(() =>
      expect(shelf.of("hub.mcpShare")).toEqual([
        { server: "n1", computers: null, by: ownKept.app() },
      ]),
    );
    expect(desk.of("mcp.importServers")).toEqual([]);
    const result = await dialog("Results");
    expect(result.getByText(shared ? /Imported$/ : /Imported, but only on the hub/)).toBeTruthy();
  },
);

test("a refusal stops the batch before it tells the original computers", async () => {
  const { user, shelf, desk } = await openMcp({
    shelf: [],
    mcp: [],
    desk: [server("a", notes), server("b", tickets)],
  });
  shelf.answers["hub.mcpAdd"] = undefined!;
  await user.click(screen.getByRole("button", { name: "Move all to the hub" }));
  await user.click((await dialog("Move to Shelf?")).getByRole("button", { name: "Move" }));
  expect(await screen.findByText(/notes on Desk. No hub.mcpAdd/)).toBeTruthy();
  expect(shelf.of("hub.mcpAdd")).toHaveLength(1);
  expect(desk.of("hub.mcpMove")).toEqual([]);
});

test("a server private to the hub is shared in place", async () => {
  const { user, shelf } = await openMcp({ mcp: [] });
  const local = within(screen.getByRole("region", { name: "Shelf" }));
  await user.click(local.getByRole("button", { name: "Move tickets to the hub" }));
  await user.click(
    (await dialog("Let other computers use tickets?")).getByRole("button", {
      name: "Let them use it",
    }),
  );
  await waitFor(() => expect(shelf.of("hub.mcpShare")).toHaveLength(1));
  expect(shelf.of("hub.mcpAdd")).toEqual([]);
  await waitFor(() => expect(screen.queryByText("Only on one computer")).toBeNull());
});

test("copying from a connection adds a shared server on the hub and leaves it off", async () => {
  const watcher = server("n1", notes);
  if (watcher.transport.kind !== "command") throw new Error();
  watcher.transport.startWithSession = true;
  const { user, shelf, desk } = await openMcp({ desk: [watcher] });
  await user.click(screen.getByRole("button", { name: "Import" }));
  await user.click(await screen.findByRole("menuitem", { name: "From another connection…" }));
  const copy = await dialog("Copy from another connection");
  await user.click(copy.getByRole("button", { name: "From Desk" }));
  await user.click(copy.getByRole("checkbox"));
  await user.click(copy.getByRole("button", { name: "Review" }));
  await user.click(copy.getByRole("button", { name: "Confirm copy" }));
  await waitFor(() =>
    expect(shelf.of("hub.mcpAdd")).toEqual([
      { ...notes, enabled: false, computers: null, by: ownKept.app() },
    ]),
  );
  expect(desk.of("hub.mcpMove")).toEqual([]);
});

test("a disconnect closes an open form without switching to a local add", async () => {
  const { user, shelf, desk } = await openMcp();
  await user.click(screen.getByRole("button", { name: "Add a server" }));
  await dialog("Add server");
  await act(async () => {
    shelf.disconnect();
    await flush();
  });
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Add server" })).toBeNull());
  expect(screen.queryByRole("button", { name: "Add a server" })).toBeNull();
  expect(desk.of("mcp.add")).toEqual([]);
});
