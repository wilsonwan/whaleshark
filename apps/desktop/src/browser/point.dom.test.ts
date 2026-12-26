import { expect, test, vi } from "vite-plus/test";
import type { WebContents } from "electron";
import { controls } from "./controls";
import { inspectPage, picture } from "./point";

vi.mock("electron", () => ({
  nativeImage: { createFromBitmap: (pixels: Buffer) => ({ toJPEG: () => pixels }) },
}));

test("a mark reads visible words and the closest button without touching the page or taking field contents", () => {
  const root = document.createElement("div");
  root.innerHTML =
    '<button id="buy"><span>Buy\u202e now</span><input type="password" value="pass"><input value="typed"><textarea>draft</textarea><span contenteditable>edited</span><span data-private>private</span><span hidden>hidden</span></button>';
  document.body.append(root);
  root.id = "product-card";
  const before = root.outerHTML;
  const rect = () =>
    DOMRect.fromRect({ x: 0, y: 0, width: innerWidth / 2, height: innerHeight / 2 });
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(rect);
  Object.defineProperty(Range.prototype, "getBoundingClientRect", {
    configurable: true,
    value: rect,
  });
  Object.defineProperty(Element.prototype, "checkVisibility", {
    configurable: true,
    value: () => true,
  });
  const actions = controls("", false);
  const at = (selector: string) => {
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      value: () => root.querySelector(selector),
    });
    return inspectPage(actions, { x: 0.1, y: 0.1 });
  };
  const capture = inspectPage(actions);
  expect(capture && capture !== "changed" && capture.masks).toHaveLength(6);
  expect(at("span")).toEqual({
    role: "button",
    text: "Buy now",
    selector: "#buy",
    x: 0,
    y: 0,
    width: 0.5,
    height: 0.5,
  });
  for (const selector of [
    "input[type=password]",
    "input[value=typed]",
    "textarea",
    "[contenteditable]",
    "[data-private]",
  ])
    expect(at(selector)).toBeNull();
  expect(root.outerHTML).toBe(before);
  root.querySelector("span")!.textContent = "🌿".repeat(180);
  inspectPage(actions);
  expect(at("span")).toMatchObject({ text: "🌿".repeat(120) });
  root.remove();
});

test("a button beside a field in nested open roots stays visible and selectable", () => {
  const host = document.createElement("div");
  document.body.append(host);
  const outer = host.attachShadow({ mode: "open" });
  const inner = document.createElement("div");
  outer.append(inner);
  const root = inner.attachShadow({ mode: "open" });
  root.innerHTML = '<button id="save">Save</button><input value="private">';
  const button = root.querySelector("button")!,
    field = root.querySelector("input")!;
  const rect = (x: number) =>
    DOMRect.fromRect({ x, y: 0, width: innerWidth / 2, height: innerHeight / 2 });
  host.getBoundingClientRect = () => rect(0);
  button.getBoundingClientRect = () => rect(0);
  field.getBoundingClientRect = () => rect(innerWidth / 2);
  Object.defineProperty(Element.prototype, "checkVisibility", {
    configurable: true,
    value: () => true,
  });
  Object.defineProperty(Range.prototype, "getBoundingClientRect", {
    configurable: true,
    value: () => rect(0),
  });
  for (const [tree, target] of [
    [document, host],
    [outer, inner],
    [root, button],
  ] as const)
    Object.defineProperty(tree, "elementFromPoint", { configurable: true, value: () => target });
  const actions = controls("", false);
  expect(inspectPage(actions)).toMatchObject({
    masks: [{ x: 0.5, y: 0, width: 0.5, height: 0.5 }],
  });
  const place = { x: 0.1, y: 0.1 };
  expect(inspectPage(actions, place)).toMatchObject({
    role: "button",
    text: "Save",
    selector: "#save",
  });
  Object.defineProperty(root, "elementFromPoint", { configurable: true, value: () => field });
  expect(inspectPage(actions, place)).toBeNull();
  inner.dispatchEvent(new Event("scroll"));
  expect(inspectPage(actions, place)).toBe("changed");
  host.remove();
});

test("a nested scroll invalidates the picture before a different item can be selected", () => {
  const list = document.createElement("div");
  document.body.append(list);
  Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => list });
  const actions = controls("", false);
  inspectPage(actions);
  list.scrollTop = 20;
  list.dispatchEvent(new Event("scroll"));
  expect(inspectPage(actions, { x: 0.1, y: 0.1 })).toBe("changed");
  list.remove();
});

function shadowPage() {
  const boxes = { width: 40, height: 40, masks: [{ x: 0.25, y: 0.25, width: 0.5, height: 0.5 }] };
  const inspect = vi.fn(async () => boxes);
  const pixels = Buffer.alloc(40 * 40 * 4);
  const fields = [
    { nodeName: "INPUT", nodeId: 3 },
    {
      nodeName: "DIV",
      nodeId: 4,
      attributes: ["contenteditable", "true"],
      children: [{ nodeName: "#text", nodeId: 5 }],
    },
  ];
  const quads = new Map<number, number[][]>([
    [3, [[2, 2, 8, 2, 8, 8, 2, 8]]],
    [4, [[2, 32, 8, 32, 8, 36, 2, 36]]],
    [5, [[2, 32, 32, 32, 32, 36, 2, 36]]],
  ]);
  const wc = {
    debugger: {
      isAttached: () => false,
      attach: vi.fn(),
      detach: vi.fn(),
      sendCommand: async (method: string, params: { nodeId: number }) => {
        if (method === "DOM.getDocument")
          return { root: { shadowRoots: [{ shadowRootType: "closed", children: fields }] } };
        const bounds = quads.get(params.nodeId);
        if (!bounds) throw Error("No field geometry");
        expect(method).toBe("DOM.getContentQuads");
        return { quads: bounds };
      },
    },
    executeJavaScriptInIsolatedWorld: inspect,
    capturePage: async () => ({
      isEmpty: () => false,
      getSize: () => ({ width: 40, height: 40 }),
      toBitmap: () => pixels,
    }),
  } as unknown as WebContents;
  return { wc, inspect, boxes, pixels, quads };
}

test("fields including closed shadow inputs are covered and moving fields cancel capture", async () => {
  const { wc, inspect, boxes, pixels } = shadowPage();
  const frame = await picture(wc);
  expect(frame).toBe("data:image/jpeg;base64," + pixels.toString("base64"));
  expect(pixels[39 * 4]).toBe(0);
  for (let y = 2; y < 8; y++)
    expect(pixels.subarray((y * 40 + 2) * 4, (y * 40 + 8) * 4).every((byte) => byte === 255)).toBe(
      true,
    );
  for (let y = 10; y < 30; y++)
    expect(
      pixels.subarray((y * 40 + 10) * 4, (y * 40 + 30) * 4).every((byte) => byte === 255),
    ).toBe(true);
  inspect.mockResolvedValueOnce({ ...boxes, masks: [] });
  expect(await picture(wc)).toBeUndefined();
});

test("a hidden field with no rendered boxes does not prevent capture", async () => {
  const { wc, quads } = shadowPage();
  quads.set(3, []);
  expect(await picture(wc)).toMatch(/^data:image/);
});
test("unknown field bounds prevent capture", async () => {
  const { wc, quads } = shadowPage();
  quads.delete(3);
  await expect(picture(wc)).rejects.toThrow("No field geometry");
});
test("a closed editable field masks words beyond its own edge", async () => {
  const { wc } = shadowPage();
  const frame = await picture(wc);
  const pixels = Buffer.from(frame!.split(",")[1]!, "base64");
  for (let y = 32; y < 36; y++)
    expect(pixels.subarray((y * 40 + 2) * 4, (y * 40 + 32) * 4).every((byte) => byte === 255)).toBe(
      true,
    );
});

test("a changed result cannot be selected from an earlier picture", async () => {
  const result = document.createElement("button");
  result.id = "result";
  document.body.append(result);
  result.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: 0, width: 80, height: 40 });
  Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => result });
  const actions = controls("", false);
  result.setAttribute("aria-label", "First");
  inspectPage(actions);
  const place = { x: 0.01, y: 0.01 };
  expect(inspectPage(actions, place)).toMatchObject({ text: "First" });
  result.setAttribute("aria-label", "Next");
  await Promise.resolve();
  expect(inspectPage(actions, place)).toBe("changed");
  result.remove();
});
