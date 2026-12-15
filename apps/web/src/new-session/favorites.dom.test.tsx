import { act, screen } from "@testing-library/react";
import type { Entity, FavoriteModel } from "@whaleshark/protocol";
import { beforeEach, expect, test } from "vite-plus/test";
import { createMockSource } from "../sessions/mock";
import { createServerSource } from "../sessions/server-source";
import { noCapabilities, type Agent } from "../sessions/data";
import { renderApp } from "../test/app";
import { connectedState, fakeServer, flush, machine, result } from "../test/server";
import { project } from "../test/sessions";
import {
  browserKey,
  fullText,
  readBrowserFavorites,
  refusedText,
  unansweredText,
} from "./favorites";

const key = browserKey();
const small = { agent: "fake", model: "small", name: "Small" };
const large = { agent: "fake", model: "large", name: "Large", provider: "Harbor" };
const added = result({});
const refusal = (code: string) => ({ outcome: "error", code, message: "No." }) as const;
const lost = (reason: "connection_lost" | "not_connected") =>
  ({ outcome: "failure", reason }) as const;
const list = (seq: number, models: FavoriteModel[]): Entity => ({
  kind: "favorites",
  id: "machine",
  seq,
  data: { models },
});
const keep = (...models: FavoriteModel[]) => localStorage.setItem(key, JSON.stringify(models));

beforeEach(() => localStorage.clear());

async function connect({ features = ["favorites"], models = [] as FavoriteModel[] } = {}) {
  const fake = fakeServer(connectedState(1, "0.0.0", features));
  const source = createServerSource(fake.server);
  await flush();
  const subscribed = async (connection: number) => {
    fake.subscribed(connection, {
      epoch: `e${connection}`,
      seq: 2,
      reset: true,
      entities: [machine("forge", 1), ...(features.length ? [list(2, models)] : [])],
    });
    await flush();
  };
  await subscribed(1);
  const favorites = source.favorites!;
  return {
    fake,
    favorites,
    sent: () =>
      fake.requests.filter(({ method }) => method.startsWith("favorites.")).map((r) => r.params),
    reconnect: async () => {
      fake.setState({ ...connectedState(1), state: "connecting" } as never);
      fake.setState(connectedState(2, "0.0.0", features));
      await flush();
      await subscribed(2);
    },
  };
}

test("a server without the feature keeps the browser's list and is asked nothing", async () => {
  keep(small);
  const { favorites, sent } = await connect({ features: [] });
  expect(favorites.models()).toBeUndefined();
  expect(sent()).toEqual([]);
  expect(readBrowserFavorites(key)).toEqual([small]);
});

test("the browser's list moves one model at a time, in order, once", async () => {
  keep(small, large);
  const { fake, sent, reconnect } = await connect();
  expect(sent()).toEqual([small]);
  fake.replyTo("favorites.add", added);
  await flush();
  expect(sent()).toEqual([large]);
  fake.replyTo("favorites.add", added);
  await flush();
  expect(localStorage.getItem(key)).toBeNull();
  await reconnect();
  expect(sent()).toEqual([]);
});

test("a model whose answer was lost is not sent again, and the rest move later", async () => {
  keep(small, large);
  const { fake, sent, reconnect } = await connect();
  fake.replyTo("favorites.add", lost("connection_lost"));
  await reconnect();
  expect(sent()).toEqual([large]);
});

test("a model that was never sent, or met a passing error, stays for the next connection", async () => {
  for (const answer of [lost("not_connected"), refusal("internal")]) {
    keep(small, large);
    const { fake, sent, reconnect } = await connect();
    fake.replyTo("favorites.add", answer);
    await flush();
    expect(readBrowserFavorites(key)).toEqual([small, large]);
    await reconnect();
    expect(sent()).toEqual([small]);
  }
});

test("a model the server will never take is dropped", async () => {
  keep(small, large);
  const { fake, sent } = await connect();
  fake.replyTo("favorites.add", refusal("limit_reached"));
  await flush();
  expect(sent()).toEqual([large]);
  expect(readBrowserFavorites(key)).toEqual([]);
});

test("a star and its removal show at once, and go back with a reason when refused", async () => {
  const { fake, favorites } = await connect({ models: [large] });
  const star = favorites.toggle(small);
  expect(favorites.models()).toEqual([large, small]);
  fake.replyTo("favorites.add", refusal("limit_reached"));
  expect(await star).toBe(fullText);
  expect(favorites.models()).toEqual([large]);
  const unstar = favorites.toggle(large);
  expect(favorites.models()).toEqual([]);
  fake.replyTo("favorites.remove", lost("connection_lost"));
  expect(await unstar).toBe(unansweredText);
  expect(favorites.models()).toEqual([large]);
});

test("a star taken back before its answer stays back", async () => {
  const { fake, favorites, sent } = await connect();
  const star = favorites.toggle(small);
  const unstar = favorites.toggle(small);
  expect(sent()).toEqual([small, { agent: "fake", model: "small" }]);
  fake.changed(1, "e1", 2, 3, [list(3, [small])]);
  fake.replyTo("favorites.add", added);
  expect(await star).toBeUndefined();
  expect(favorites.models()).toEqual([]);
  fake.changed(1, "e1", 3, 4, [list(4, [])]);
  fake.replyTo("favorites.remove", added);
  expect(await unstar).toBeUndefined();
  expect(favorites.models()).toEqual([]);
});

test("another client's change shows, and the list stays while disconnected", async () => {
  const { fake, favorites } = await connect({ models: [small] });
  fake.changed(1, "e1", 2, 3, [list(3, [small, large])]);
  expect(favorites.models()).toEqual([small, large]);
  fake.setState({ ...connectedState(1), state: "connecting" } as never);
  expect(favorites.models()).toEqual([small, large]);
});

test("the picker shows the server's list and says when a star was refused", async () => {
  const { fake, favorites } = await connect({ models: [small] });
  const agent: Agent = {
    id: "fake",
    name: "Fake",
    state: "ready",
    version: null,
    message: null,
    modes: [],
    capabilities: { ...noCapabilities, models: true },
  };
  const row = { description: null, isDefault: false, levels: [] };
  const source = {
    ...createMockSource(
      { projects: [project("p1", "api")], sessions: [] },
      {
        agents: [agent],
        models: {
          fake: [
            { ...row, id: "small", name: "Small", isDefault: true },
            { ...row, id: "large", name: "Large" },
          ],
        },
      },
    ),
    favorites,
  };
  const { user } = renderApp({ source });
  const star = (name: string) => screen.getByRole("button", { name: `Favorite ${name}` });
  await user.click(await screen.findByRole("button", { name: /Agent and model, Fake Small/ }));
  expect(star("Small").getAttribute("aria-pressed")).toBe("true");
  await user.click(star("Large"));
  expect(star("Large").getAttribute("aria-pressed")).toBe("true");
  expect(localStorage.getItem(key)).toBeNull();
  await act(async () => {
    fake.replyTo("favorites.add", refusal("not_allowed"));
    await flush();
  });
  expect(star("Large").getAttribute("aria-pressed")).toBe("false");
  expect(screen.getByRole("alert").textContent).toBe(refusedText);
  act(() => fake.changed(1, "e1", 2, 3, [list(3, [])]));
  expect(star("Small").getAttribute("aria-pressed")).toBe("false");
});
