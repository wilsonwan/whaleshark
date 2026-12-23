import {
  favoritesEntityId,
  maxFavoriteModels,
  maxFavoritesBytes,
  methods,
  type DirectoryChanged,
} from "@whaleshark/protocol";
import { expect, test } from "vite-plus/test";
import { Directory } from "./directory.ts";
import { Favorites } from "./favorites.ts";
import { SavedSettings } from "./saved-settings/index.ts";
import { memoryDatabase } from "./test-connection.ts";

function setup(db = memoryDatabase(), containsToken: (text: string) => boolean = () => false) {
  const directory = new Directory();
  const logs: string[] = [];
  const favorites = new Favorites({
    saved: new SavedSettings(db, () => Date.now()),
    now: () => Date.now(),
    db,
    directory,
    containsToken,
    log: (line) => logs.push(line),
  });
  favorites.load();
  const changes: DirectoryChanged[] = [];
  directory.subscribe(undefined, (change) => changes.push(change));
  const models = () => directory.get("favorites", favoritesEntityId)?.data.models;
  return { db, logs, favorites, changes, models };
}

const small = { agent: "fake", model: "small", name: "Small" };
const large = { agent: "fake", model: "harbor/large", name: "Large", provider: "Harbor" };
const other = { agent: "other", model: "small", name: "Small" };

test("the list is empty at first and keeps the order of starring over a restart", () => {
  const { db, favorites, models } = setup();
  expect(models()).toEqual([]);
  for (const model of [large, small, other]) favorites.add(model);
  expect(models()).toEqual([large, small, other]);
  expect(setup(db).models()).toEqual([large, small, other]);
});

test("a model removed and starred again goes to the end", () => {
  const { favorites, models } = setup();
  for (const model of [small, large]) favorites.add(model);
  favorites.remove(small);
  favorites.add(small);
  expect(models()).toEqual([large, small]);
});

test("each change is one directory change, and a repeat is none", () => {
  const { favorites, changes, models } = setup();
  favorites.add(small);
  favorites.add({ ...small, name: "Renamed" });
  expect(models()).toEqual([small]);
  expect(changes).toHaveLength(1);
  favorites.remove(small);
  favorites.remove(small);
  expect(models()).toEqual([]);
  expect(changes).toHaveLength(2);
});

test("a full list refuses one more and still takes one it has", () => {
  const { favorites, models } = setup();
  for (let index = 0; index < maxFavoriteModels; index++)
    favorites.add({ ...small, model: `m${index}` });
  expect(() => favorites.add(small)).toThrow(expect.objectContaining({ code: "limit_reached" }));
  favorites.add({ ...small, model: "m0" });
  expect(models()).toHaveLength(maxFavoriteModels);
});

test("the encoded list stays within its bytes", () => {
  const { favorites, models } = setup();
  const long = "🐋".repeat(200);
  const add = (index: number) =>
    favorites.add({ ...small, model: `m${index}`, name: long, provider: long });
  expect(() => {
    for (let index = 0; index < maxFavoriteModels; index++) add(index);
  }).toThrow(expect.objectContaining({ code: "limit_reached" }));
  expect(Buffer.byteLength(JSON.stringify({ models: models() }))).toBeLessThanOrEqual(
    maxFavoritesBytes,
  );
});

test("private text is refused", () => {
  const { favorites, models } = setup(undefined, (text) => text.includes("token"));
  expect(() => favorites.add({ ...small, provider: "token" })).toThrow(
    expect.objectContaining({ code: "not_allowed" }),
  );
  expect(models()).toEqual([]);
});

test("a stored row that cannot be read is left out and logged", () => {
  const { db, favorites } = setup();
  favorites.add(small);
  new SavedSettings(db, () => 0).keepEarlier("favorites", new Map([["fake/a b", { name: "Bad" }]]));
  const next = setup(db);
  expect(next.models()).toEqual([small]);
  expect(next.logs).toHaveLength(1);
});

test("the params are bounded", () => {
  const { params } = methods["favorites.add"];
  expect(params.safeParse({ ...large, name: "🐋".repeat(200) }).success).toBe(true);
  for (const bad of [
    { name: "" },
    { name: "n".repeat(201) },
    { provider: "" },
    { provider: "p".repeat(201) },
    { model: "m".repeat(101) },
    { model: "a b" },
    { agent: "a".repeat(65) },
  ])
    expect(params.safeParse({ ...large, ...bad }).success).toBe(false);
});
