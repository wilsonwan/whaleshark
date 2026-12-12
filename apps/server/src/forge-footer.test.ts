import { expect, test } from "vite-plus/test";
import {
  forgeCommentFooter as footer,
  maxForgeCommentLength,
  encodeMessage,
} from "@whaleshark/protocol";
import { hasFooter, withFooter } from "./forge-bodies.ts";
import {
  answer,
  comment,
  connection,
  detail,
  note,
  pull,
  thread,
  threads,
} from "./forge-read-test-support.ts";
import { repository, standIn } from "./forge-test-support.ts";
import { none } from "./pull-request-test-support.ts";
import { root, useSessionServers } from "./test-session-server.ts";

useSessionServers();

test("the two LF separator preserves a final bare carriage return", () => {
  const marked = withFooter("hello\r");
  expect(marked).toBe("hello\r\n\n" + footer);
  expect(withFooter(marked)).toBe(marked);
});

test("normalise only a whole final footer line and its separator", () => {
  expect(footer).toBe("<sub>Sent from Whaleshark</sub>");
  expect(withFooter("")).toBe(footer);
  expect(hasFooter(footer)).toBe(true);
  const text = " \r\nFirst\nsecond  ";
  const marked = text + "\n\n" + footer;
  expect(withFooter(text)).toBe(marked);
  for (const value of [
    marked,
    marked + " \r\n\t",
    text + "\r\n\r\n" + footer,
    marked + "\n\n" + footer,
    text + "\n" + footer,
  ]) {
    expect(hasFooter(value)).toBe(true);
    expect(withFooter(value)).toBe(marked);
  }
  for (const value of [
    "> " + footer,
    "a" + footer,
    marked + " other",
    marked + "\nmore",
    text + "\n " + footer,
  ]) {
    expect(hasFooter(value)).toBe(false);
    expect(withFooter(value)).toBe(value + "\n\n" + footer);
  }
  expect(Array.from(withFooter("🌊".repeat(maxForgeCommentLength)))).toHaveLength(65536);
});

test("conversation and thread flags come from the complete body, even beyond a cut", async () => {
  const gh = standIn(root);
  const long = withFooter("x".repeat(65536));
  const prefix = withFooter("x".repeat(maxForgeCommentLength));
  const quoted = prefix + "\nmore";
  gh.answer(none, {
    Pull: detail(pull),
    Threads: threads([thread]),
    Bodies: answer({
      nodes: [
        { id: "review", body: long },
        { ...comment, body: quoted },
      ],
    }),
    Comment: answer({ node: { ...comment, body: long } }),
  });
  const full = await gh.forge.readPullRequestFull(repository, 42, gh.request());
  expect(full.threads[0]!.comments[0]).toMatchObject({
    cut: true,
    fromApp: true,
    body: "x".repeat(65536),
  });
  expect(full.commentPage.items[0]).toMatchObject({ cut: true, fromApp: false, body: prefix });
  expect(await gh.forge.readComment(repository, note.id, gh.request())).toMatchObject({
    cut: true,
    fromApp: true,
  });
});

test("full pages count fetched flags and leave unfetched comments unmarked when the budget runs out", async () => {
  const gh = standIn(root);
  const items = Array.from({ length: 50 }, (_, i) => ({ ...note, id: "n" + i }));
  const body = withFooter("🌊".repeat(maxForgeCommentLength));
  gh.answer(
    {},
    {
      Comments: detail({ comments: connection(items) }),
      Bodies: Array.from({ length: 5 }, (_, i) =>
        answer({ nodes: items.slice(10 * i, 10 * i + 10).map(({ id }) => ({ id, body })) }),
      ),
    },
  );
  const result = await gh.forge.listComments(repository, 42, null, gh.request());
  expect(result.items).toHaveLength(50);
  expect(result.items[0]).toMatchObject({ fromApp: true, cut: false });
  expect(result.items[8]).toMatchObject({ fromApp: true, cut: true });
  expect(result.items[9]!.fromApp).toBe(true);
  expect(result.items[10]!.fromApp).toBeUndefined();
  expect(gh.api()).toHaveLength(2);
  expect(encodeMessage({ type: "reply", id: 1, result }).length).toBeLessThan(4 * 1024 * 1024);
});
