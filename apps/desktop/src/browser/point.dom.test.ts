import { expect, onTestFinished, test, vi } from "vite-plus/test";
import type { WebContents } from "electron";
import { controls } from "./controls";
import { pageMarkResult, pageProperties, type PageMarkCommand } from "@whaleshark/protocol";
import { markPage } from "./selection";
import { inspectPage, markPicture, pageTools, picture, screenshot } from "./point";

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
  expect(capture && capture !== "changed" && "masks" in capture && capture.masks).toHaveLength(6);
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
  const inspect = vi.fn(async (): Promise<unknown> => boxes);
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

test("a pulsing or moving selection keeps its masked picture and latest outline", async () => {
  const { wc, inspect, boxes, pixels } = shadowPage();
  const viewport = { width: 40, height: 40 };
  const button = { id: 1, x: 0, y: 0, width: 0.2, height: 0.2, styles: { opacity: "1" } };
  const before = { viewport, elements: [button], matched: true, hit: null };
  const capture = (after: unknown) => {
    inspect
      .mockResolvedValueOnce(before)
      .mockResolvedValueOnce(boxes)
      .mockResolvedValueOnce(boxes)
      .mockResolvedValueOnce(after);
    return markPicture(wc, "page", { kind: "pick", x: 0.1, y: 0.1 });
  };
  for (const change of [{ styles: { opacity: "0.5" } }, { x: 0.4 }]) {
    const elements = [{ ...button, ...change }];
    const result = await capture({ ...before, matched: false, elements });
    expect(result).toMatchObject({
      elements,
      matched: true,
      frame: "data:image/jpeg;base64," + pixels.toString("base64"),
    });
  }
  expect((await capture({ ...before, elements: [{ ...button, id: 2 }] }))?.frame).toBeUndefined();
  expect(
    (await capture({ ...before, viewport: { ...viewport, width: 80 } }))?.frame,
  ).toBeUndefined();
  expect((await capture({ ...before, detached: true, elements: [] }))?.frame).toBeUndefined();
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

test("picks track live buttons by identity and undo restores a preview with separate computed baselines", () => {
  const root = document.createElement("div");
  root.innerHTML =
    '<button style="font-size: 14px !important; margin: 2px">Save</button><button style="font-size: 20px">Buy</button><input value="private">';
  document.body.append(root);
  const [first, second, field] = Array.from(root.children) as [
    HTMLElement,
    HTMLElement,
    HTMLElement,
  ];
  const before = root.innerHTML;
  const press = vi.fn();
  root.addEventListener("click", press);
  const bounds = (left: number) =>
    DOMRect.fromRect({
      x: left * innerWidth,
      y: innerHeight / 4,
      width: innerWidth / 8,
      height: innerHeight / 4,
    });
  first.getBoundingClientRect = () => bounds(0.125);
  second.getBoundingClientRect = () => bounds(0.625);
  field.getBoundingClientRect = () => bounds(0.875);
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: (x: number) => (x < innerWidth / 2 ? first : x < innerWidth * 0.875 ? second : field),
  });
  Object.defineProperty(Element.prototype, "checkVisibility", {
    configurable: true,
    value: () => true,
  });
  Object.defineProperty(Range.prototype, "getBoundingClientRect", {
    configurable: true,
    value: () => bounds(0.125),
  });
  Object.defineProperty(CSS, "supports", { configurable: true, value: () => true });
  const tools = pageTools(controls("", false));
  const run = (command: PageMarkCommand) => markPage(tools, pageProperties, "this load", command);
  run({ kind: "start" });
  expect(run({ kind: "hover", x: 0.2, y: 0.3 })?.hit?.width).toBe(0.125);
  const pick = { kind: "pick", x: 0.2, y: 0.3 } as const;
  run(pick);
  expect(run(pick)?.elements).toHaveLength(1);
  expect(run({ kind: "box", x: 0.3, y: 0.25, width: 0.2, height: 0.25 })?.matched).toBe(false);
  const both = run({ kind: "box", x: 0, y: 0, width: 1, height: 1 });
  expect(both?.elements.map((e) => e.text)).toEqual(["Save", "Buy"]);
  expect(press).not.toHaveBeenCalled();
  const change = (value: string) => run({ kind: "style", property: "font-size", value });
  change("30px");
  expect(change("40px")?.elements.map((e) => e.changes)).toEqual(
    ["14px", "20px"].map((old) => [{ property: "font-size", old, new: "40px" }]),
  );
  expect(first.style.fontSize).toBe("40px");
  expect(second.style.fontSize).toBe("40px");
  run({ kind: "select", ids: [2] });
  expect(first.style.fontSize).toBe("14px");
  expect(first.style.getPropertyPriority("font-size")).toBe("important");
  expect(second.style.fontSize).toBe("40px");
  run({ kind: "select", ids: [1, 2] });
  expect(first.style.fontSize).toBe("40px");
  first.getBoundingClientRect = () => bounds(0.25);
  expect(run({ kind: "refresh" })?.elements[0]?.x).toBe(0.25);
  expect(change("14px")?.elements[0]?.changes).toEqual([]);
  expect(markPage(tools, pageProperties, "other load", { kind: "stop" })).toBeUndefined();
  expect(second.style.fontSize).toBe("14px");
  run({ kind: "stop" });
  expect(root.innerHTML).toBe(before);
  expect(run(pick)).toBeUndefined();
  run({ kind: "start" });
  run(pick);
  change("40px");
  const replacement = first.cloneNode(false) as HTMLElement;
  replacement.style.fontSize = "22px";
  first.replaceWith(replacement);
  expect(run({ kind: "refresh" })?.detached).toBe(true);
  expect(replacement.style.fontSize).toBe("22px");
  expect(first.style.fontSize).toBe("14px");
  root.remove();
});

function previewButtons() {
  const first = document.createElement("button");
  const second = document.createElement("button");
  document.body.append(first, second);
  first.style.setProperty("font-size", "22px", "important");
  second.setAttribute("aria-label", "Buy");
  first.getBoundingClientRect = () => DOMRect.fromRect({ width: 80, height: 20 });
  second.getBoundingClientRect = () =>
    DOMRect.fromRect({
      x: second.style.padding ? innerWidth + 10 : 100,
      width: second.style.width ? 0 : 80,
      height: 20,
    });
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: (x: number) => (x < 100 ? first : second),
  });
  Object.defineProperty(Element.prototype, "checkVisibility", {
    configurable: true,
    value: () => true,
  });
  Object.defineProperty(CSS, "supports", { configurable: true, value: () => true });
  const tools = pageTools(controls("", false));
  const run = (command: PageMarkCommand) => markPage(tools, pageProperties, "preview", command);
  run({ kind: "start" });
  run({ kind: "pick", x: 10 / innerWidth, y: 0 });
  run({ kind: "pick", x: 110 / innerWidth, y: 0 });
  onTestFinished(() => {
    run({ kind: "stop" });
    first.remove();
    second.remove();
  });
  return { first, second, run };
}

test("a preview can move a selected button outside the picture or collapse it and still reset", () => {
  const { run } = previewButtons();
  for (const [property, value] of [
    ["padding", "60px"],
    ["width", "0px"],
  ] as const) {
    const result = run({ kind: "style", property, value });
    expect(result?.elements).toMatchObject([
      { id: 1, changes: [{ property, new: value }] },
      { id: 2, text: "Buy", width: 0, changes: [{ property, new: value }] },
    ]);
    expect(pageMarkResult.parse(run({ kind: "refresh" }))).toEqual(result);
    const reset = run({ kind: "style", property, value: "" });
    expect(reset?.elements).toMatchObject([
      { id: 1, changes: [] },
      { id: 2, width: 80 / innerWidth, changes: [] },
    ]);
  }
});

test("reset, erasure and stop restore script-set styles when style attributes are blocked", () => {
  const { first, second, run } = previewButtons();
  vi.spyOn(first, "setAttribute").mockImplementation(() => {});
  const change = (value: string) => run({ kind: "style", property: "font-size", value });
  change("40px");
  expect(getComputedStyle(first).fontSize).toBe("40px");
  change("");
  expect(getComputedStyle(first).fontSize).toBe("22px");
  change("40px");
  run({ kind: "select", ids: [2] });
  expect(getComputedStyle(first).fontSize).toBe("22px");
  run({ kind: "select", ids: [1, 2] });
  expect(getComputedStyle(first).fontSize).toBe("40px");
  run({ kind: "stop" });
  expect(getComputedStyle(first).fontSize).toBe("22px");
  expect(first.style.getPropertyPriority("font-size")).toBe("important");
  expect(second.hasAttribute("style")).toBe(false);
});

test("the agent gets only the masked viewport and no picture after a change or cancellation", async () => {
  const { wc, pixels, inspect, boxes } = shadowPage();
  const controller = new AbortController();
  const current = vi.fn(async () => true);
  const take = () => screenshot(wc, controller.signal, current);
  const note = picture(wc);
  await expect(take()).rejects.toMatchObject({ code: "browser_unavailable" });
  await note;
  expect(await take()).toEqual({ width: 40, height: 40, picture: pixels.toString("base64") });
  expect(pixels[(3 * 40 + 3) * 4]).toBe(255);
  expect(pixels[(15 * 40 + 15) * 4]).toBe(255);
  expect(pixels[39 * 4]).toBe(0);
  current.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  await expect(take()).rejects.toMatchObject({ code: "not_found" });
  inspect.mockResolvedValueOnce({ ...boxes, masks: [] });
  await expect(take()).rejects.toMatchObject({ code: "browser_unavailable" });
  const capture = wc.capturePage.bind(wc);
  vi.spyOn(wc, "capturePage").mockImplementation(async () => {
    controller.abort();
    return capture();
  });
  await expect(take()).rejects.toMatchObject({ name: "AbortError" });
});
