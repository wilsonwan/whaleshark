import { act, screen, waitFor, within } from "@testing-library/react";
import type { FavoriteModel } from "@whaleshark/protocol";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import { showView } from "../history";
import { noCapabilities, ok, type Agent, type Model, type Outcome } from "../sessions";
import { deferred } from "../test/agents";
import { createMockSource, renderApp, sampleSettings, type MockSource } from "../test/app";
import { modelRows, openPicker, picker } from "../test/composer-picker";
import { project, session } from "../test/sessions";
import { browserKey } from "./favorites";

const agentNamed = (id: string, name: string, state: Agent["state"] = "ready"): Agent => ({
  id,
  name,
  state,
  version: null,
  message: null,
  modes: [{ mode: "ask", enforcedBy: "agent" }],
  capabilities: { ...noCapabilities, models: true },
});
const fir = agentNamed("fir", "Fir");
const oak = agentNamed("oak", "Oak");
const modelNamed = (name: string, isDefault = false): Model => ({
  id: name.toLowerCase(),
  name,
  description: null,
  isDefault,
  levels: [],
});
const models = {
  fir: [modelNamed("Needle", true), modelNamed("Cone"), modelNamed("Bark")],
  oak: [modelNamed("Leaf", true), modelNamed("Acorn")],
};
const favorite = (agent: string, name: string): FavoriteModel => ({
  agent,
  model: name.toLowerCase(),
  name,
});

beforeEach(() => localStorage.clear());

function app(
  favorites: FavoriteModel[],
  {
    agents = [fir, oak],
    off = [] as string[],
    inSession = false,
    prepare = (_source: MockSource) => {},
  } = {},
) {
  localStorage.setItem(browserKey(), JSON.stringify(favorites));
  const source = createMockSource(
    {
      projects: [project("p1", "alpha")],
      sessions: inSession ? [session("a", { agent: "fir", state: "done", model: "needle" })] : [],
      settings: {
        ...sampleSettings,
        agentPreferences: Object.fromEntries(off.map((agent) => [agent, { off: true }])),
      },
    },
    { agents, models },
  );
  prepare(source);
  const view = renderApp({ source });
  act(() => showView(inSession ? { kind: "session", id: "a" } : { kind: "new" }));
  return { ...view, source };
}

type User = ReturnType<typeof app>["user"];
const open = async (user: User) => {
  await waitFor(() => expect(picker().getAttribute("aria-label")).toContain("Needle"));
  const popup = await openPicker(user);
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("searchbox")));
  return popup;
};
const star = () => screen.getByRole("button", { name: "Favorite models" });
const pressed = (element: HTMLElement) => element.getAttribute("aria-pressed") === "true";
const names = () => modelRows().map((row) => row.text);
const all = ["Needle Default", "Cone", "Bark"];

test("opens on the favorites with the star pressed and the agent in use marked beside it", async () => {
  const { user } = app([favorite("fir", "Cone"), favorite("oak", "Acorn")]);
  const popup = await open(user);
  expect(names()).toEqual(["Cone", "Acorn"]);
  expect(pressed(star())).toBe(true);
  const own = popup.getByRole("button", { name: "Fir" });
  expect(pressed(own)).toBe(false);
  expect(own.getAttribute("aria-current")).toBe("true");
  expect(popup.getByRole("button", { name: "Oak" }).getAttribute("aria-current")).toBeNull();
  await user.click(own);
  expect(names()).toEqual(all);
  expect(pressed(own)).toBe(true);
});

test("without a favorite it opens on the agent in use", async () => {
  const { user } = app([]);
  await open(user);
  expect(names()).toEqual(all);
  expect(pressed(star())).toBe(false);
});

test("a favorite counts only while its agent is on, there and signed in, and its model is listed", async () => {
  const cases: [FavoriteModel, Parameters<typeof app>[1]][] = [
    [favorite("oak", "Acorn"), { off: ["oak"] }],
    [favorite("oak", "Acorn"), { agents: [fir] }],
    [favorite("oak", "Acorn"), { agents: [fir, agentNamed("oak", "Oak", "signed-out")] }],
    [favorite("fir", "Gone"), {}],
  ];
  for (const [item, options] of cases) {
    const { user, unmount } = app([item], options);
    await open(user);
    expect(names()).toEqual(all);
    unmount();
  }
});

test("a session opens on the favorites of its own agent only", async () => {
  const other = app([favorite("oak", "Acorn")], { inSession: true });
  await open(other.user);
  expect(names()).toEqual(all);
  other.unmount();
  const { user } = app([favorite("oak", "Acorn"), favorite("fir", "Bark")], { inSession: true });
  await open(user);
  expect(names()).toEqual(["Bark"]);
});

test("another list stays until the picker closes, and so do the favorites without a last star", async () => {
  const { user } = app([favorite("fir", "Cone")]);
  const popup = await open(user);
  await user.click(popup.getByRole("button", { name: "Fir" }));
  await user.click(popup.getByRole("button", { name: "Bark" }));
  expect(names()).toEqual(all);
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await user.click(picker());
  expect(names()).toEqual(["Cone"]);
  await user.click(screen.getByRole("button", { name: "Favorite Cone" }));
  expect(pressed(star())).toBe(true);
  expect(screen.getByText("Star a model to save it here.")).toBeTruthy();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await user.click(picker());
  expect(pressed(star())).toBe(false);
  expect(names()).toEqual(all);
});

test("typing looks in the favorites first, and in every model when nothing fits there", async () => {
  const { user, source } = app([favorite("fir", "Cone")]);
  const listed = vi.spyOn(source, "listModels");
  await open(user);
  const search = screen.getByRole("searchbox");
  await user.type(search, "co");
  expect(names()).toEqual(["Cone"]);
  expect(listed).not.toHaveBeenCalledWith("oak");
  await user.clear(search);
  await user.type(search, "a");
  await waitFor(() => expect(names()).toEqual(["Acorn", "Bark", "Leaf"]));
  await user.clear(search);
  await user.type(search, "zebra");
  expect(screen.getByText("No matching models")).toBeTruthy();
  await user.clear(search);
  expect(names()).toEqual(["Cone"]);
  await user.type(search, "leaf{Enter}");
  await waitFor(() => expect(picker().getAttribute("aria-label")).toContain("Oak Leaf"));
});

test("a search in a session stays with the models of its agent", async () => {
  const { user } = app([favorite("fir", "Cone")], { inSession: true });
  await open(user);
  await user.type(screen.getByRole("searchbox"), "a");
  expect(names()).toEqual(["Bark"]);
});

test("the arrow key starts on the model in use when it is listed, else on the first", async () => {
  const first = app([favorite("fir", "Cone"), favorite("fir", "Needle")]);
  await open(first.user);
  await first.user.keyboard("{ArrowDown}");
  expect(document.activeElement?.textContent).toContain("Needle");
  first.unmount();
  const { user } = app([favorite("fir", "Cone"), favorite("fir", "Bark")]);
  await open(user);
  await user.keyboard("{ArrowDown}");
  expect(document.activeElement?.textContent).toContain("Cone");
});

test("no list shows while the models that decide it are being read", async () => {
  const reply = deferred<Outcome<Model[]>>();
  const { user } = app([favorite("fir", "Cone")], {
    prepare: (source) => {
      vi.spyOn(source, "listModels").mockReturnValue(reply.promise);
    },
  });
  await user.click(await screen.findByRole("button", { name: /^Agent and model, Fir/ }));
  const popup = within(screen.getByRole("dialog", { name: "Agent and model" }));
  expect(popup.getByText("Loading models…")).toBeTruthy();
  expect(modelRows()).toEqual([]);
  expect(pressed(star()) || pressed(popup.getByRole("button", { name: "Fir" }))).toBe(false);
  await act(async () => reply.resolve(ok(models.fir)));
  expect(names()).toEqual(["Cone"]);
});

test("no list shows while the server has not told its favorites", async () => {
  let told: FavoriteModel[] | undefined;
  const listeners = new Set<() => void>();
  const none: FavoriteModel[] = [];
  const { user } = app([], {
    prepare: (source) => {
      source.favorites = {
        models: () => told ?? none,
        loading: () => !told,
        subscribe: (listener) => {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
        apply: () => {},
        sync: () => {},
        toggle: () => Promise.resolve(undefined),
      };
    },
  });
  await open(user);
  expect(modelRows()).toEqual([]);
  act(() => {
    told = [favorite("fir", "Bark")];
    for (const listener of listeners) listener();
  });
  expect(names()).toEqual(["Bark"]);
});
