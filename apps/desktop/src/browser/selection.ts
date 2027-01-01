import type { PageMarkCommand, PageMarkResult, PageProperty } from "@whaleshark/protocol";
import type { pageTools } from "./point";

type Styled = HTMLElement | SVGElement;
type Values = Record<PageProperty, string>;
interface Entry {
  node: Styled;
  description: NonNullable<ReturnType<ReturnType<typeof pageTools>["describe"]>>;
  original: Values;
  proposed: Map<PageProperty, string>;
  inline: string | null;
  cssText: string;
}
interface Selection {
  token: string;
  entries: Map<number, Entry>;
  ids: number[];
  stop: () => void;
}

// Runs in the isolated world. Only the arguments and browser globals are available there.
export function markPage(
  tools: ReturnType<typeof pageTools>,
  properties: readonly PageProperty[],
  token: string,
  command: PageMarkCommand,
): PageMarkResult | undefined {
  const key = Symbol.for("whaleshark.selection");
  const world = globalThis as typeof globalThis & { [key]?: Selection };
  const { box, privateElement, atPoint, describe } = tools;
  function restore(entry: Entry) {
    if (!entry.proposed.size) return;
    const { node, inline, cssText } = entry;
    if (inline === null) node.removeAttribute("style");
    else {
      // A page's CSP can block style attributes while allowing CSSOM writes.
      node.style.cssText = cssText;
      if (inline !== cssText) node.setAttribute("style", inline);
    }
  }
  function apply(entry: Entry) {
    for (const [property, value] of entry.proposed)
      entry.node.style.setProperty(property, value, "important");
  }
  if (command.kind === "start") {
    world[key]?.stop();
    const selection: Selection = {
      token,
      entries: new Map(),
      ids: [],
      stop() {
        for (const id of selection.ids) restore(selection.entries.get(id)!);
        window.removeEventListener("pagehide", selection.stop);
        delete world[key];
      },
    };
    world[key] = selection;
    window.addEventListener("pagehide", selection.stop);
  }
  const selection = world[key];
  if (!selection || selection.token !== token) return;
  if (command.kind === "stop") {
    selection.stop();
    return;
  }
  const { entries } = selection;
  function eligible(node: Element | null): node is Styled {
    if (
      !(node instanceof HTMLElement || node instanceof SVGElement) ||
      !node.isConnected ||
      node.matches("html,body,script,style,template,noscript,[hidden]")
    )
      return false;
    for (let parent: Element | null = node; parent;) {
      if (privateElement(parent)) return false;
      const root = parent.getRootNode();
      parent = parent.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
    }
    return true;
  }
  function styles(node: Styled) {
    const style = getComputedStyle(node);
    return Object.fromEntries(
      properties.map((p) => [p, style.getPropertyValue(p).slice(0, 256)]),
    ) as Values;
  }
  const ids = selection.ids;
  let matched = false;
  function choose(node: Styled) {
    matched = true;
    if (ids.some((id) => entries.get(id)?.node === node) || ids.length >= 256) return;
    const description = describe(node);
    if (!description) return;
    const id = entries.size + 1;
    entries.set(id, {
      node,
      description,
      original: styles(node),
      inline: node.getAttribute("style"),
      cssText: node.style.cssText,
      proposed: new Map(),
    });
    ids.push(id);
  }
  const viewport = { width: innerWidth, height: innerHeight };
  if (command.kind === "hover" || command.kind === "pick") {
    const node = atPoint(command);
    const hit =
      eligible(node) && node.checkVisibility({ opacityProperty: true, visibilityProperty: true })
        ? box(node.getBoundingClientRect())
        : null;
    if (command.kind === "hover") return { viewport, hit, matched: !!hit, elements: [] };
    if (hit && eligible(node)) choose(node);
  }
  if (command.kind === "box") {
    const roots: (Document | ShadowRoot)[] = [document];
    const nodes = new Set<Styled>();
    for (const root of roots) {
      for (const node of root.querySelectorAll("*")) {
        if (node.shadowRoot) roots.push(node.shadowRoot);
        const b = box(node.getBoundingClientRect());
        if (
          !b ||
          b.x < command.x ||
          b.y < command.y ||
          b.x + b.width > command.x + command.width ||
          b.y + b.height > command.y + command.height
        )
          continue;
        const hit = atPoint({ x: b.x + b.width / 2, y: b.y + b.height / 2 });
        if (
          hit === node &&
          eligible(node) &&
          node.checkVisibility({ opacityProperty: true, visibilityProperty: true })
        )
          nodes.add(node);
      }
    }
    for (const node of nodes) choose(node);
  }
  if (command.kind === "select") {
    const next = [...new Set(command.ids)];
    if (next.some((id) => !eligible(entries.get(id)?.node ?? null))) return;
    for (const id of ids) if (!next.includes(id)) restore(entries.get(id)!);
    for (const id of next) if (!ids.includes(id)) apply(entries.get(id)!);
    selection.ids = next;
  }
  const active = selection.ids.map((id) => entries.get(id)!);
  if (active.some((entry) => !eligible(entry.node))) {
    selection.stop();
    return { viewport, hit: null, matched: false, elements: [], detached: true };
  }
  if (command.kind === "style") {
    const { property, value } = command;
    if (value && !CSS.supports(property, value)) return;
    const probe = document.createElement("span").style;
    probe.setProperty(property, value);
    const equivalent =
      property === "font-weight" && value === "bold"
        ? "700"
        : property === "font-weight" && value === "normal"
          ? "400"
          : probe.getPropertyValue(property);
    for (const entry of active) {
      restore(entry);
      if (!value || value === entry.original[property] || equivalent === entry.original[property])
        entry.proposed.delete(property);
      else entry.proposed.set(property, value);
      apply(entry);
    }
  }
  const elements: PageMarkResult["elements"] = [];
  for (const id of selection.ids) {
    const entry = entries.get(id)!;
    entry.description = describe(entry.node) ?? {
      ...entry.description,
      ...tools.clipped(entry.node.getBoundingClientRect()),
    };
    const current = styles(entry.node);
    const changes = Array.from(entry.proposed, ([property, value]) => ({
      property,
      old: entry.original[property],
      new: value,
    }));
    elements.push({ ...entry.description, id, styles: current, changes });
  }
  return { viewport, elements, hit: null, matched };
}
