import { describe, expect, test } from "vite-plus/test";
import { agentItem, toolItem, userItem } from "../test/timeline";
import type { Tool, ToolStatus } from "./model";
import { openedPulls, withPulls } from "./opened-pulls";
import { readerRows } from "./reader";
import { groupWork } from "./work";

const url = (number: number) => `https://github.com/acme/widget/pull/${number}`;
const command = (text: string, output: string): Tool => ({
  kind: "command",
  command: text,
  output,
  exitCode: 0,
});
const create = (seq: number, number: number, status?: ToolStatus) =>
  toolItem(seq, command("git push && gh pr create --fill", `pushed\n${url(number)}\n`), status);
const numbers = (items: Parameters<typeof openedPulls>[0]) =>
  openedPulls(items).map(({ seq, pulls }) => [seq, ...pulls.map(({ number }) => number)]);

describe("the pull requests an agent opened", () => {
  test("those of one turn are one card at the last of them, and another turn has its own", () => {
    expect(
      numbers([
        userItem(1),
        create(2, 41),
        create(3, 42),
        agentItem(4),
        userItem(5),
        create(6, 43),
        create(7, 41),
      ]),
    ).toEqual([
      [3, 41, 42],
      [6, 43],
    ]);
  });

  test("a turn that the agent began itself has its own card", () => {
    const notice = { id: "n", seq: 3, rev: 3, time: 3, kind: "notice", text: "Ended" } as const;
    const items = [userItem(1), create(2, 41), { ...notice, startsTurn: true } as const];
    expect(numbers([...items, create(4, 42)])).toEqual([
      [2, 41],
      [4, 42],
    ]);
  });

  test("a call that failed, that only read or that reused one opened nothing", () => {
    const tool = (output: string): Tool => ({
      kind: "other",
      name: "mcp__whaleshark__pull_request_create",
      summary: null,
      input: null,
      output,
    });
    expect(
      numbers([
        create(1, 1, "failed"),
        toolItem(2, command("gh pr view 2", url(2))),
        toolItem(3, command("echo gh-pr create", url(3))),
        toolItem(4, tool(JSON.stringify({ number: 4, url: url(4), created: false }))),
        toolItem(5, tool(JSON.stringify({ number: 5, url: url(5), created: true }))),
        toolItem(6, command("gh pr create", "https://github.com/acme/widget/pull/new/branch")),
      ]),
    ).toEqual([[5, 5]]);
  });

  test("the card stands after the steps that hold the call and before the answer", () => {
    const items = [userItem(1), create(2, 41), toolItem(3, command("ls", "a")), agentItem(4)];
    const rows = groupWork(readerRows(items, "Balanced", false));
    expect(withPulls(rows, openedPulls(items)).map((row) => row.kind)).toEqual([
      "entry",
      "work",
      "pulls",
      "entry",
    ]);
  });
});
