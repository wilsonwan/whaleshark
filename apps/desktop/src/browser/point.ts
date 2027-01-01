import { pageProperties, type PageMarkCommand, type PageMarkResult } from "@whaleshark/protocol";
import { markPage } from "./selection";
import { nativeImage, type WebContents } from "electron";
import { BrowserReadError, maxPictureBytes } from "@whaleshark/protocol";
import { inAppWorld } from "../page-view";
import { controls } from "./controls";

type Box = { x: number; y: number; width: number; height: number };

// Electron runs this source in the isolated world, without module bindings.
export function inspectPage(
  actions: ReturnType<typeof controls>,
  point?: { x: number; y: number },
  verify = false,
  tools = pageTools(actions),
) {
  const key = Symbol.for("whaleshark.picture");
  const world = globalThis as typeof globalThis & {
    [key]?: { stop: () => void; current: () => boolean };
  };
  let watch: ((root: Document | ShadowRoot) => void) | undefined;
  if (point || verify) {
    if (!world[key]?.current()) return "changed" as const;
  } else {
    world[key]?.stop();
    const viewport = [innerWidth, innerHeight, scrollX, scrollY].join();
    const scrolls = new AbortController();
    function stop() {
      scrolls.abort();
      observer.disconnect();
      delete world[key];
    }
    const observer = new MutationObserver(stop);
    watch = (root) => {
      root.addEventListener("scroll", stop, { capture: true, signal: scrolls.signal });
      observer.observe(root, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
      });
    };
    world[key] = {
      stop,
      current: () => viewport === [innerWidth, innerHeight, scrollX, scrollY].join(),
    };
  }
  const { box, privateElement, atPoint, describe } = tools;
  if (!point) {
    const masks: Box[] = [];
    const roots: (Document | ShadowRoot)[] = [document];
    let remaining = 10000;
    for (const root of roots) {
      watch?.(root);
      const nodes = root.querySelectorAll("*");
      remaining -= nodes.length;
      if (remaining < 0) return null;
      for (const node of nodes) {
        if (node.shadowRoot) roots.push(node.shadowRoot);
        if (!privateElement(node)) continue;
        const bounds = box(node.getBoundingClientRect());
        if (bounds) masks.push(bounds);
        if (
          node instanceof HTMLElement &&
          (node.isContentEditable ||
            node.matches("[contenteditable],[role=textbox],[role=searchbox]"))
        ) {
          const range = document.createRange();
          range.selectNodeContents(node);
          const words = box(range.getBoundingClientRect());
          if (words) masks.push(words);
        }
        if (masks.length > 512) return null;
      }
    }
    return { masks, width: innerWidth, height: innerHeight, scrollX, scrollY };
  }
  const element = atPoint(point);
  return element && describe(element);
}

export function pageTools(actions: ReturnType<typeof controls>) {
  function clipped(rect: DOMRect) {
    const fraction = (n: number) => Math.min(1, Math.max(0, n));
    const x = fraction(rect.left / innerWidth);
    const y = fraction(rect.top / innerHeight);
    return {
      x,
      y,
      width: fraction(rect.right / innerWidth) - x,
      height: fraction(rect.bottom / innerHeight) - y,
    };
  }
  function box(rect: DOMRect) {
    const bounds = clipped(rect);
    return bounds.width > 0 && bounds.height > 0 ? bounds : null;
  }
  function privateElement(node: Element) {
    return (
      node.matches(
        "[data-private],[data-secret],input,textarea,select,option,iframe,frame,object,embed,[contenteditable],[role=textbox],[role=searchbox],[role=combobox]",
      ) ||
      (node instanceof HTMLElement && node.isContentEditable) ||
      ["disc", "circle", "square"].includes(
        getComputedStyle(node).getPropertyValue("-webkit-text-security"),
      )
    );
  }
  function atPoint(point: { x: number; y: number }) {
    const x = point.x * innerWidth,
      y = point.y * innerHeight;
    let at = document.elementFromPoint(x, y);
    if (!at) return null;
    for (;;) {
      for (let node: Element | null = at; node; node = node.parentElement)
        if (privateElement(node)) return null;
      const child: Element | null | undefined = at.shadowRoot?.elementFromPoint(x, y);
      if (!child || child === at) break;
      at = child;
    }
    const element =
      at.closest("button,a[href],[role=button],[role=link],[role=tab],h1,h2,h3,h4,h5,h6,svg") ?? at;
    return element;
  }
  function describe(element: Element) {
    const bounds = box(element.getBoundingClientRect());
    if (!bounds) return null;
    const clean = (value: string, length: number) =>
      Array.from(
        value
          .slice(0, length * 2)
          .replace(/[\p{C}\p{Z}]+/gu, " ")
          .trim(),
      )
        .slice(0, length)
        .join("");
    const role = clean(
      element.getAttribute("role") || actions.role(element) || element.localName,
      32,
    );
    let words = "";
    const walker = document.createTreeWalker(
      element,
      NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
      {
        acceptNode(node) {
          if (
            node instanceof Element &&
            (privateElement(node) ||
              node.matches("script,style,template,noscript,[hidden],[aria-hidden=true]"))
          )
            return NodeFilter.FILTER_REJECT;
          return NodeFilter.FILTER_ACCEPT;
        },
      },
    );
    const range = document.createRange();
    for (let i = 0; i < 500 && words.length < 256; i++) {
      const child = walker.nextNode();
      if (!child) break;
      if (
        !(child instanceof Text) ||
        !child.parentElement?.checkVisibility({ opacityProperty: true, visibilityProperty: true })
      )
        continue;
      range.selectNodeContents(child);
      if (box(range.getBoundingClientRect())) words += " " + child.substringData(0, 256);
    }
    const path: string[] = [];
    for (let node: Element | null = element; node && path.length < 4; node = node.parentElement) {
      if (/^[\w-]{1,60}$/.test(node.id)) {
        path.unshift("#" + CSS.escape(node.id));
        break;
      }
      let index = 1;
      for (let prior = node.previousElementSibling; prior; prior = prior.previousElementSibling)
        index++;
      path.unshift(CSS.escape(node.localName.slice(0, 32)) + ":nth-child(" + index + ")");
    }
    return {
      ...bounds,
      role,
      text: clean(
        words.trim() || element.getAttribute("aria-label") || element.getAttribute("alt") || "",
        120,
      ),
      selector: path.join(" > "),
    };
  }

  return { box, clipped, privateElement, atPoint, describe };
}

function toolsSource() {
  return `(${pageTools.toString()})((${controls.toString()})("",false))`;
}

function inspect(wc: WebContents, point?: { x: number; y: number }, verify = false) {
  const code = `(${inspectPage.toString()})(null,${JSON.stringify(point)},${verify},${toolsSource()})`;
  return inAppWorld(wc, code) as Promise<ReturnType<typeof inspectPage>>;
}

interface DomNode {
  nodeId: number;
  nodeName: string;
  attributes?: string[];
  shadowRootType?: string;
  shadowRoots?: DomNode[];
  children?: DomNode[];
}

async function shadowMasks(wc: WebContents, width: number, height: number) {
  const { root } = (await wc.debugger.sendCommand("DOM.getDocument", {
    depth: -1,
    pierce: true,
  })) as { root: DomNode };
  const fields: number[] = [];
  function visit(node: DomNode, closed: boolean, insideField = false) {
    const field =
      closed &&
      (["INPUT", "TEXTAREA", "SELECT", "IFRAME", "OBJECT", "EMBED"].includes(node.nodeName) ||
        node.attributes?.some(
          (name, i, attrs) =>
            i % 2 === 0 &&
            (["contenteditable", "data-secret", "data-private"].includes(name) ||
              (name === "role" && ["textbox", "searchbox", "combobox"].includes(attrs[i + 1]!))),
        ));
    if (field || (insideField && node.nodeName === "#text")) fields.push(node.nodeId);
    for (const child of node.children ?? []) visit(child, closed, insideField || field);
    for (const child of node.shadowRoots ?? [])
      if (child.shadowRootType !== "user-agent")
        visit(child, closed || child.shadowRootType === "closed", insideField || field);
  }
  visit(root, false);
  if (fields.length > 512) throw Error("Too many fields");
  const bounds = await Promise.all(
    fields.map(async (nodeId) => {
      const { quads } = (await wc.debugger.sendCommand("DOM.getContentQuads", { nodeId })) as {
        quads: number[][];
      };
      if (!Array.isArray(quads)) throw Error("Missing field bounds");
      return quads;
    }),
  );
  return bounds.flat().map((quad) => {
    if (quad.length !== 8 || !quad.every(Number.isFinite)) throw Error("Missing field bounds");
    const xs = quad.filter((_, i) => i % 2 === 0),
      ys = quad.filter((_, i) => i % 2 === 1);
    const x = Math.max(0, Math.min(...xs) / width),
      y = Math.max(0, Math.min(...ys) / height);
    return {
      x,
      y,
      width: Math.min(1, Math.max(...xs) / width) - x,
      height: Math.min(1, Math.max(...ys) / height) - y,
    };
  });
}

export async function picture(wc: WebContents) {
  const masked = await capture(wc);
  if (masked) return "data:image/jpeg;base64," + masked.safe.toJPEG(90).toString("base64");
}

export async function screenshot(
  wc: WebContents,
  signal: AbortSignal,
  current: () => Promise<boolean>,
) {
  const check = async () => {
    signal.throwIfAborted();
    if (!(await current())) throw new BrowserReadError("not_found");
    signal.throwIfAborted();
  };
  await check();
  const masked = await capture(wc, signal);
  await check();
  if (!masked) throw new BrowserReadError();
  const { width, height, safe } = masked;
  for (const quality of [90, 75, 55, 35, 15]) {
    const jpeg = safe.toJPEG(quality);
    if (jpeg.length && jpeg.length <= maxPictureBytes)
      return { width, height, picture: jpeg.toString("base64") };
  }
  throw new BrowserReadError("too_large");
}

const capturing = new WeakSet<WebContents>();

async function capture(wc: WebContents, signal?: AbortSignal) {
  if (capturing.has(wc)) return;
  capturing.add(wc);
  try {
    return await captureMasked(wc, signal);
  } finally {
    capturing.delete(wc);
  }
}

async function captureMasked(wc: WebContents, signal?: AbortSignal) {
  const before = await inspect(wc);
  if (
    !before ||
    before === "changed" ||
    !("masks" in before) ||
    !before.masks ||
    before.width <= 0 ||
    before.height <= 0
  )
    return;
  const own = !wc.debugger.isAttached();
  if (own) wc.debugger.attach("1.3");
  try {
    const shadows = () => shadowMasks(wc, before.width, before.height);
    const extra = await shadows();
    signal?.throwIfAborted();
    const image = await wc.capturePage();
    signal?.throwIfAborted();
    if (
      image.isEmpty() ||
      JSON.stringify(extra) !== JSON.stringify(await shadows()) ||
      JSON.stringify(before) !== JSON.stringify(await inspect(wc, undefined, true))
    )
      return;
    return maskedPicture(image, [...before.masks, ...extra]);
  } finally {
    if (own && wc.debugger.isAttached()) wc.debugger.detach();
  }
}

function maskedPicture(image: Electron.NativeImage, masks: Box[]) {
  const { width, height } = image.getSize();
  const pixels = image.toBitmap();
  if (width <= 0 || height <= 0 || pixels.length !== width * height * 4) return;
  for (const box of masks) {
    if (box.width <= 0 || box.height <= 0) continue;
    const left = Math.max(0, Math.floor(box.x * width) - 2);
    const right = Math.min(width, Math.ceil((box.x + box.width) * width) + 2);
    const bottom = Math.min(height, Math.ceil((box.y + box.height) * height) + 2);
    for (let y = Math.max(0, Math.floor(box.y * height) - 2); y < bottom; y++)
      pixels.fill(255, 4 * (y * width + left), 4 * (y * width + right));
  }
  const safe = nativeImage.createFromBitmap(pixels, { width, height });
  return { width, height, safe };
}

export function pointedAt(wc: WebContents, x: unknown, y: unknown) {
  if (typeof x === "number" && x >= 0 && x <= 1 && typeof y === "number" && y >= 0 && y <= 1)
    return inspect(wc, { x, y });
}

export async function markPicture(wc: WebContents, token: string, command: PageMarkCommand) {
  const run = async (action: PageMarkCommand) => {
    const code = `(${markPage.toString()})(${toolsSource()},${JSON.stringify(pageProperties)},${JSON.stringify(token)},${JSON.stringify(action)})`;
    return (await inAppWorld(wc, code)) as PageMarkResult | undefined;
  };
  const before = await run(command);
  if (!before || command.kind === "hover" || command.kind === "stop") return before;
  if (before.detached) return before;
  if (command.kind === "style" || command.kind === "select")
    await inAppWorld(
      wc,
      "new Promise(done => { setTimeout(() => done(false), 250); requestAnimationFrame(() => requestAnimationFrame(() => done(true))) })",
    );
  const frame = await picture(wc);
  if (!frame) return before;
  const after = await run({ kind: "refresh" });
  if (!after) return;
  if (
    before.viewport.width !== after.viewport.width ||
    before.viewport.height !== after.viewport.height ||
    after.detached ||
    before.elements.length !== after.elements.length ||
    before.elements.some((element, i) => element.id !== after.elements[i]?.id)
  )
    return { ...after, matched: before.matched };
  return { ...after, frame, matched: before.matched };
}
