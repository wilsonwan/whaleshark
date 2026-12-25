import {
  hubFeature,
  hubMcpFeature,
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
  mcp = [{ server: "t1", computers: null, uses: [] }] as HubState["mcp"],
  hubFeatures = withMcp,
} = {}) {
  chooseScope(null);
  const opened = await openPage("mcp", "MCP servers", ["Shelf", "Desk", "Lamp"], (computers) => {
    serve(computers[0]!, shelf, hubFeatures);
    serve(computers[1]!, desk);
    serve(computers[2]!);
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

test("a computer that joined shows the servers of the hub beside its own", async () => {
  const { desk } = await openMcp({ desk: [server("n1", notes)] });
  const hub = within(await screen.findByRole("region", { name: "On the hub" }));
  expect(hub.getByRole("group", { name: "hub-tickets" })).toBeTruthy();
  expect(row("hub-tickets").getByText(/Runs on Shelf/)).toBeTruthy();
  const own = within(screen.getByRole("region", { name: "Only on Desk" }));
  expect(own.getByRole("group", { name: "notes" })).toBeTruthy();
  expect(desk.of("hub.mcpLeaveOut")).toEqual([]);
});

test("leaves a server of the hub out here, or for one agent", async () => {
  const { user, desk } = await openMcp();
  await screen.findByRole("group", { name: "hub-tickets" });
  await unfold(user, "hub-tickets");
  await user.click(row("hub-tickets").getByText("Choose by project or agent"));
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
  await openMcp({ mcp: [{ server: "t1", computers: [idOf(3)], uses: [] }] });
  expect(await screen.findByText("No servers on the hub for Desk yet.")).toBeTruthy();
  expect(screen.queryByRole("group", { name: "hub-tickets" })).toBeNull();
});

test("a new server with a web address starts on the hub, and a program on this computer", async () => {
  const { user, shelf } = await openMcp({ mcp: [], shelf: [] });
  await user.click(await screen.findByRole("button", { name: "Add a server" }));
  const add = await dialog("Add server");
  const isOn = (name: string | RegExp) =>
    add.getByRole("button", { name }).getAttribute("aria-pressed");
  expect(isOn("Only on Desk")).toBe("true");
  await user.click(add.getByRole("button", { name: "HTTP" }));
  expect(isOn(/^On the hub/)).toBe("true");
  expect(add.getByText(/The hub, Shelf, sees what agents send/)).toBeTruthy();
  await user.type(add.getByLabelText("Server name"), "tickets");
  await user.type(add.getByLabelText("URL"), "https://tickets.example/mcp");
  await user.click(add.getByRole("button", { name: "Review" }));
  await user.click(add.getByRole("button", { name: "Confirm and save" }));
  await waitFor(() => expect(shelf.of("hub.mcpAdd")).toHaveLength(1));
  expect(shelf.of("hub.mcpAdd")[0]).toMatchObject({
    name: "tickets",
    enabled: true,
    computers: null,
  });
  expect(await screen.findByRole("group", { name: "hub-tickets" })).toBeTruthy();
});

test("says with whose rights a program runs on the hub, and limits the name there", async () => {
  const { user, shelf } = await openMcp({ mcp: [], shelf: [] });
  await user.click(await screen.findByRole("button", { name: "Add a server" }));
  const add = await dialog("Add server");
  await user.click(add.getByRole("button", { name: /^On the hub/ }));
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
  await waitFor(() => expect(desk.of("hub.mcpMove")).toEqual([{ server: "own", to: "tickets" }]));
  expect(shelf.of("hub.mcpAdd")).toEqual([
    { ...tickets, computers: null, moved: true, by: ownKept.app() },
  ]);
  expect(await screen.findByText(/It stays on here until the one on the hub works/)).toBeTruthy();
  await screen.findByRole("group", { name: "hub-tickets" });
  expect(row("hub-tickets").getByText("Needs a key")).toBeTruthy();
  await act(async () =>
    desk.tell({
      mcpHere: { ...emptyHere, moved: [{ server: "own", to: "tickets", done: true }] },
    }),
  );
  expect(row("tickets").getByText(/^Off here, because it runs on the hub now/)).toBeTruthy();
  expect(row("tickets").getByRole("button", { name: "Remove tickets here" })).toBeTruthy();
});

test("a refused move says why and keeps the server", async () => {
  const { user, shelf, desk } = await openMcp({ desk: [server("own", tickets)], mcp: [] });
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
  await screen.findByRole("group", { name: "hub-tickets" });
  await user.click(
    row("hub-tickets").getByRole("button", { name: "Add the key on Shelf for tickets" }),
  );
  expect(await screen.findByRole("button", { name: "Add the key for tickets" })).toBeTruthy();
});

test("a name that this computer has itself keeps the hub's server out, with the reason", async () => {
  await openMcp({ desk: [server("own", { ...notes, name: "hub-tickets" })] });
  const hub = within(await screen.findByRole("region", { name: "On the hub" }));
  expect(hub.getByText(/a server of Desk itself has or had the name hub-tickets/)).toBeTruthy();
});

test("an earlier version on the hub says that it is too old and no way to add there", async () => {
  const { user } = await openMcp({ hubFeatures: [hubFeature, otherComputersFeature] });
  expect(
    await screen.findByText("The server on Shelf is too old to run MCP servers on the hub."),
  ).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Add a server" }));
  const add = await dialog("Add server");
  expect(add.queryByRole("button", { name: /^On the hub/ })).toBeNull();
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
  expect(screen.getByText(/^This app is not connected to Shelf, which is the hub/)).toBeTruthy();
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
