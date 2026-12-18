import { describe, expect, test, vi } from "vite-plus/test";
import { z } from "zod";
import { itemExamples } from "./examples.ts";
import { encodeMessage } from "./messages.ts";
import { methods } from "./methods.ts";
import { pageSchema } from "./pages.ts";
import { itemContentSchema, timelineItemSchema, type KnownItem } from "./timeline.ts";
import { timelineChangedSchema } from "./timeline-sync.ts";

const max = Number.MAX_SAFE_INTEGER;
const page = {
  id: "X-01".repeat(16),
  title: "🐋".repeat(120),
  size: 4 * 1024 * 1024,
  createdAt: max,
  updatedAt: max,
  removed: false,
};
const item = {
  kind: "page",
  page: page.id,
  title: page.title,
  size: page.size,
  removed: page.removed,
};
const list = methods["pages.list"];
const read = methods["pages.read"];

describe("page items", () => {
  test("a reader without the page kind keeps only the example's envelope", () => {
    const example = (itemExamples as KnownItem[]).find((entry) => entry.kind === "page")!;
    expect(timelineItemSchema.parse(example)).toEqual(example);
    const { id, seq, rev, time } = example;
    const older = z.union(
      itemContentSchema.options.filter(
        (option) => ("shape" in option ? option.shape : option.in.shape).kind.value !== "page",
      ),
    );
    const parser = vi
      .spyOn(itemContentSchema, "safeParse")
      .mockImplementation((value) => older.safeParse(value));
    try {
      expect(timelineItemSchema.parse(example)).toEqual({ id, seq, rev, time, kind: "unknown" });
    } finally {
      parser.mockRestore();
    }
  });

  test("a title has 1 to 120 Unicode code points on one line", () => {
    expect(itemContentSchema.parse(item)).toEqual(item);
    expect(itemContentSchema.safeParse({ ...item, title: "a" }).success).toBe(true);
    for (const title of [
      "",
      "a".repeat(121),
      page.title + "x",
      "a\n",
      "\t",
      "\u2028",
      "\u2029",
      "\ud800",
    ]) {
      expect(itemContentSchema.safeParse({ ...item, title }).success).toBe(false);
      expect(pageSchema.safeParse({ ...page, title }).success).toBe(false);
    }
  });

  test("a page id has 1 to 64 ASCII letters, digits or hyphens", () => {
    const params = (id: string) => read.params.safeParse({ session: "s", page: id }).success;
    expect(params("a")).toBe(true);
    expect(params(page.id)).toBe(true);
    for (const id of ["", page.id + "x", "a_b", "../a", "a/b", "é", "a\n"]) {
      expect(params(id)).toBe(false);
      expect(itemContentSchema.safeParse({ ...item, page: id }).success).toBe(false);
    }
  });

  test("the size is a whole number of bytes from 0 to 4 MiB and removed is a boolean", () => {
    expect(itemContentSchema.safeParse({ ...item, size: 0, removed: true }).success).toBe(true);
    for (const fields of [{ size: -1 }, { size: 1.5 }, { size: page.size + 1 }, { removed: 0 }]) {
      expect(itemContentSchema.safeParse({ ...item, ...fields }).success).toBe(false);
      expect(pageSchema.safeParse({ ...page, ...fields }).success).toBe(false);
    }
  });

  test("a timeline event carrying one maximum page item fits in 4 KiB", () => {
    const data = timelineChangedSchema.parse({
      session: "\0".repeat(200),
      epoch: "\0".repeat(100),
      previous: max - 1,
      seq: max,
      items: [{ ...item, id: "\0".repeat(100), seq: max, rev: max, time: max }],
    });
    expect(data.items[0]).toMatchObject(item);
    const event = encodeMessage({ type: "event", name: "timeline.changed", data });
    expect(event.length).toBeLessThan(4096);
  });
});

describe("page methods", () => {
  test("both require a session, and pages.read also requires a page", () => {
    for (const method of [list, read]) {
      expect(method.params.safeParse({ page: "p" }).success).toBe(false);
      expect(method.params.safeParse({ session: "", page: "p" }).success).toBe(false);
    }
    expect(read.params.safeParse({ session: "s" }).success).toBe(false);
  });

  test("a list holds at most 50 pages and fits in 34 KiB", () => {
    const pages = Array.from({ length: 50 }, (_, i) => ({
      ...page,
      id: String(i).padStart(64, "a"),
    }));
    const result = list.result.parse({ pages });
    expect(result.pages).toEqual(pages);
    expect(encodeMessage({ type: "reply", id: max, result }).length).toBeLessThan(34 * 1024);
    expect(list.result.safeParse({ pages: [...pages, page] }).success).toBe(false);
  });

  test("the creation and change times are nonnegative safe integers", () => {
    for (const key of ["createdAt", "updatedAt"]) {
      expect(pageSchema.safeParse({ ...page, [key]: 0 }).success).toBe(true);
      for (const value of [-1, 0.5, max + 1, undefined]) {
        expect(pageSchema.safeParse({ ...page, [key]: value }).success).toBe(false);
      }
    }
  });

  test("a read carries Unicode text up to 4 MiB in UTF-8, with only tab, LF and CR as controls", () => {
    const accepts = (html: string) =>
      read.result.safeParse({
        page: { ...page, size: new TextEncoder().encode(html).length },
        html,
      }).success;
    expect(accepts("")).toBe(true);
    expect(accepts("\t\r\n🍵")).toBe(true);
    for (const text of ["\0", "\u001f", "\u007f", "\u0085", "\udfff"])
      expect(accepts(text)).toBe(false);
    const html = "🐋".repeat(1024 * 1024);
    expect(read.result.safeParse({ page, html }).success).toBe(true);
    expect(read.result.safeParse({ page, html: html + "!" }).success).toBe(false);
  });

  test("a 4 MiB page that needs escaping at every byte fits in one frame", () => {
    const html = '"\\'.repeat(2 * 1024 * 1024);
    const result = read.result.parse({ page, html });
    const reply = encodeMessage({ type: "reply", id: max, result });
    expect(reply.length).toBeGreaterThan(8 * 1024 * 1024);
    expect(reply.length).toBeLessThan(8 * 1024 * 1024 + 1024);
  });
});
