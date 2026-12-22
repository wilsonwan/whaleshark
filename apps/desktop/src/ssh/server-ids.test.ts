import { expect, test } from "vite-plus/test";
import { settleServers, type ServerAt } from "./server-ids";

const at = (connection: string, kept?: string, told?: string): ServerAt => {
  const [id, epoch] = told?.split("@") ?? [];
  return { connection, ...(kept && { kept }), ...(id && epoch && { told: { id, epoch } }) };
};
const settled = (...servers: ServerAt[]) => {
  const { held, copies } = settleServers(servers);
  return { held: Object.fromEntries(held), copies: [...copies] };
};

test.each<[string, ServerAt[], Record<string, string>, string[]]>([
  ["a server that tells its id is known by it", [at("a", undefined, "X@1")], { a: "X" }, []],
  ["an older server has none", [at("a")], {}, []],
  ["the id stays while the connection is off", [at("a", "X")], { a: "X" }, []],
  ["another server at the connection replaces it", [at("a", "X", "Y@1")], { a: "Y" }, []],
  [
    "one server reached in two ways is one",
    [at("a", undefined, "X@1"), at("b", undefined, "X@1")],
    { a: "X", b: "X" },
    [],
  ],
  [
    "and stays one while a way is off or not connected again yet",
    [at("a", "X"), at("b", "X", "X@2")],
    { a: "X", b: "X" },
    [],
  ],
  [
    "a copy is kept apart from the one known longer, whatever the order",
    [at("a", undefined, "X@1"), at("b", "X", "X@2")],
    { b: "X" },
    ["a"],
  ],
  [
    "a new connection is not taken for one that is off",
    [at("a", "X"), at("b", undefined, "X@1")],
    { a: "X" },
    [],
  ],
  [
    "two that were one and now run apart are kept apart",
    [at("a", "X", "X@1"), at("b", "X", "X@2")],
    { a: "X" },
    ["b"],
  ],
  [
    "a second way to a copy does not join the first",
    [at("a", "X", "X@1"), at("b", undefined, "X@2"), at("c", undefined, "X@1")],
    { a: "X", c: "X" },
    ["b"],
  ],
])("%s", (_name, servers, held, copies) => {
  expect(settled(...servers)).toEqual({ held, copies });
});
