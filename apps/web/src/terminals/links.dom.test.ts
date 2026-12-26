import type { ILink } from "@xterm/xterm";
import { afterEach, beforeAll, expect, test, vi } from "vite-plus/test";
import { hiddenLinks, printedLinks, type LinkActions } from "./links";

beforeAll(async () => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  await import("@xterm/xterm");
});
afterEach(() => vi.restoreAllMocks());

const click = new MouseEvent("mouseup", { ctrlKey: true });
const plain = new MouseEvent("mouseup");
const command = new MouseEvent("mouseup", { metaKey: true });
const actions = () => ({
  mac: false,
  external: vi.fn(),
  local: vi.fn(),
  hint: vi.fn(),
  leave: vi.fn(),
  file: vi.fn(),
  locate: vi.fn(async (names: string[]) =>
    names.map((name) => (name.startsWith("src/") ? name : null)),
  ),
});

async function links(text: string, open: LinkActions, row = 1, cols = 100) {
  const { Terminal } = await import("@xterm/xterm");
  const screen = new Terminal({ cols });
  try {
    await new Promise<void>((resolve) => screen.write(text, resolve));
    const providers = printedLinks(screen, open);
    const results = await Promise.all(
      providers.map(
        (provider) =>
          new Promise<ILink[]>((resolve) =>
            provider.provideLinks(row, (found) => resolve(found ?? [])),
          ),
      ),
    );
    return results.flat();
  } finally {
    screen.dispose();
  }
}

test("a wrapped web address after wide text opens only on Ctrl and a primary click", async () => {
  const open = actions();
  const [link] = await links("茶 (https://example.org/a).", open, 2, 16);
  expect(link?.range).toEqual({ start: { x: 5, y: 1 }, end: { x: 9, y: 2 } });
  link!.hover!(plain, link!.text);
  expect(open.hint).toHaveBeenCalledWith(plain, link!.range);
  link!.leave!(plain, link!.text);
  expect(open.leave).toHaveBeenCalled();
  for (const event of [plain, command, new MouseEvent("mouseup", { ctrlKey: true, button: 2 })])
    link!.activate(event, link!.text);
  expect(open.external).not.toHaveBeenCalled();
  link!.activate(click, link!.text);
  expect(open.external).toHaveBeenCalledWith("https://example.org/a");
});

test("only names found in the session open in Files, at the line even with a column", async () => {
  const open = actions();
  const text = "src/a.ts (src/b.ts:23) src/c.ts:8:4 ../missing.ts";
  const found = await links(text, open);
  for (const link of found) {
    link.activate(plain, link.text);
    link.activate(click, link.text);
  }
  expect(open.file.mock.calls).toEqual([
    ["src/a.ts", undefined],
    ["src/b.ts", 23],
    ["src/c.ts", 8],
  ]);
  expect(await links(text, { ...open, locate: undefined })).toEqual([]);
});

test("a listing opens extensionless names beside other files", async () => {
  const open = actions();
  open.locate.mockImplementation(async (names) => names);
  const found = await links("Makefile  README.md", open);
  expect(open.locate).toHaveBeenCalledWith(["Makefile", "README.md"]);
  for (const link of found) link.activate(click, link.text);
  expect(open.file.mock.calls).toEqual([
    ["Makefile", undefined],
    ["README.md", undefined],
  ]);
});

test("a make diagnostic opens its extensionless file at the reported line", async () => {
  const open = actions();
  open.locate.mockResolvedValue(["Makefile", null, null]);
  const [link] = await links("Makefile:12: *** missing separator", open);
  expect(open.locate).toHaveBeenCalledWith(["Makefile", "missing", "separator"]);
  expect(link?.text).toBe("Makefile:12");
  link!.activate(click, link!.text);
  expect(open.file).toHaveBeenCalledWith("Makefile", 12);
});

test("loopback addresses stay in the session and never fall through to an outside browser", async () => {
  const open = actions();
  for (const host of ["localhost", "127.0.0.1", "0.0.0.0", "[::1]"]) {
    const text = "http://" + host + ":5173/cart?a=1#top";
    const [link] = await links(text, open);
    link!.activate(click, text);
    expect(open.local).toHaveBeenCalledWith(
      new URL(host === "0.0.0.0" ? "http://localhost:5173/cart?a=1#top" : text),
    );
    expect(await links(text, { ...open, local: undefined })).toEqual([]);
  }
  expect(open.external).not.toHaveBeenCalled();
});

test("an OSC link shows its destination and uses Command on Mac, with the same address rules", () => {
  const open = actions();
  const handler = hiddenLinks({ ...open, mac: true });
  const range = { start: { x: 1, y: 1 }, end: { x: 5, y: 1 } };
  const url = "https://localhost.example.org/start";
  handler.hover!(plain, url, range);
  expect(open.hint).toHaveBeenCalledWith(plain, range, url, false);
  expect(handler.allowNonHttpProtocols).toBe(true);
  handler.hover!(plain, "file:///src/a.ts", range);
  expect(open.hint).toHaveBeenCalledWith(plain, range, "file:///src/a.ts", true);
  for (const text of ["file:///src/a.ts", "javascript:alert(1)", "ftp://example.org", "http://"])
    handler.activate(command, text, range);
  handler.activate(plain, url, range);
  handler.activate(click, url, range);
  expect(open.external).not.toHaveBeenCalled();
  handler.activate(command, url, range);
  expect(open.external).toHaveBeenCalledWith(url);
  handler.activate(command, "https://localhost/test", range);
  expect(open.local).toHaveBeenCalledWith(new URL("https://localhost/test"));
});
