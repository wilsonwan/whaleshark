import { expect, test } from "vite-plus/test";
import { pullChain } from "./forge-github-chain.ts";
import { connection } from "./forge-read-test-support.ts";

function layer(number: number) {
  return {
    number,
    title: String(number),
    headRefName: "b" + number,
    baseRefName: "b" + (number - 1),
    state: "OPEN",
    isCrossRepository: false,
    isDraft: false,
  };
}
function chain(current: ReturnType<typeof layer>, ...others: ReturnType<typeof layer>[]) {
  const read = pullChain({ recent: connection(others), defaultBranchRef: { name: "b0" } }, current);
  expect(read?.lookup()).toBeUndefined();
  return read?.result().chain?.map((item) => item.number);
}

test("branch names order the chain from either end, capped at ten including this pull", () => {
  const layers = Array.from({ length: 13 }, (_, i) => layer(i + 1)).reverse();
  expect(chain(layer(1), ...layers)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  expect(chain(layer(13), ...layers)).toEqual([4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
  expect(chain(layer(1), layer(3))).toBeUndefined();
  expect(chain(layer(1), { ...layer(7), headRefName: "b0" })).toBeUndefined();
  expect(chain(layer(1), { ...layer(4), baseRefName: "b1" }, layer(2))).toEqual([1, 4]);
  expect(chain(layer(1), layer(2), { ...layer(3), headRefName: "b1" })).toEqual([1, 2, 3]);
  expect(chain(layer(1), { ...layer(2), headRefName: "b0" })).toEqual([1, 2]);
});

test.each([false, true])(
  "a merged alternative cannot hide a live parent or child (draft %s)",
  (isDraft) => {
    const merged = { ...layer(4), state: "MERGED" };
    expect(
      chain(
        layer(2),
        { ...merged, headRefName: "b1", baseRefName: "release" },
        { ...layer(1), isDraft },
      ),
    ).toEqual([1, 2]);
    expect(chain(layer(1), { ...merged, baseRefName: "b1" }, { ...layer(2), isDraft })).toEqual([
      1, 2,
    ]);
  },
);

test("a merged alternative on the recent page still allows an older open parent lookup", () => {
  const merged = { ...layer(4), state: "MERGED", headRefName: "b1", baseRefName: "release" };
  const read = pullChain(
    { recent: connection([merged], "more"), defaultBranchRef: { name: "b0" } },
    layer(2),
  )!;
  const lookup = read.lookup()!;
  expect(lookup.variables.parent).toBe("b1");
  lookup.read({ parent: connection([merged, layer(1)]), child: connection() });
  expect(read.lookup()).toBeUndefined();
  expect(read.result().chain?.map((item) => item.number)).toEqual([1, 2]);
});

test("a newer closed pull from the same branch leaves the open base in the chain", () => {
  const closed = { ...layer(3), headRefName: "b1", baseRefName: "other", state: "CLOSED" };
  expect(chain(layer(2), closed, layer(1))).toEqual([1, 2]);
});

test("a newer closed follow-up leaves its open sibling in the chain", () => {
  const closed = { ...layer(3), baseRefName: "b1", state: "CLOSED" };
  expect(chain(layer(1), closed, layer(2))).toEqual([1, 2]);
});

test("closed and cross-repository pulls break the chain on either side and never show one themselves", () => {
  for (const change of [{ state: "CLOSED" }, { isCrossRepository: true }]) {
    const stop = { ...layer(3), ...change };
    expect(chain(stop, layer(2), layer(4))).toBeUndefined();
    expect(chain(layer(2), layer(1), stop, layer(4))).toEqual([1, 2]);
    expect(chain(layer(4), layer(2), stop, layer(5))).toEqual([4, 5]);
  }
});

test("nine descendants leave room for an open parent outside the recent page", () => {
  const merged = { ...layer(12), state: "MERGED", headRefName: "b1", baseRefName: "release" };
  const children = Array.from({ length: 9 }, (_, i) => layer(i + 3));
  const read = pullChain(
    { recent: connection([merged, ...children], "more"), defaultBranchRef: { name: "b0" } },
    layer(2),
  )!;
  const lookup = read.lookup();
  expect(lookup?.variables.parent).toBe("b1");
  lookup!.read({ parent: connection([merged, layer(1)]) });
  expect(read.lookup()).toBeUndefined();
  expect(read.result().chain?.map((item) => item.number)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
});
