import type { BrowserActInput, BrowserOutlineItem } from "@whaleshark/protocol";

type Role = BrowserOutlineItem["role"];
type Entry = {
  node: Node;
  state: string | number | boolean | undefined;
  label?: Element;
  observer: MutationObserver;
  forget: () => void;
};
interface Index {
  handle: string;
  discard: () => void;
  removals: MutationObserver;
  refs: Map<string, Entry>;
  nodes: WeakMap<Node, string>;
}

// This function runs only in the guest's isolated world, without module bindings.
export function controls(handle: string, create: boolean) {
  const maxFieldUnits = 4000;
  const key = Symbol.for("whaleshark.browser");
  const world = globalThis as typeof globalThis & { [key]?: Index };
  if (create && world[key]?.handle !== handle) {
    const old = world[key];
    old?.discard();
    const refs = new Map<string, Entry>();
    const removals = new MutationObserver((records) => {
      let remaining = 5000;
      for (const record of records) {
        if (!record.removedNodes.length) continue;
        for (const node of record.removedNodes) {
          if ((remaining -= refs.size + 1) < 0) {
            for (const entry of refs.values()) entry.forget();
            return;
          }
          for (const entry of refs.values())
            if (node.contains(entry.node) || (entry.label && node.contains(entry.label)))
              entry.forget();
        }
      }
    });
    removals.observe(document, { childList: true, subtree: true });
    const discard = () => {
      removals.disconnect();
      for (const entry of refs.values()) entry.forget();
      delete world[key];
    };
    world[key] = { handle, refs, nodes: new WeakMap(), removals, discard };
  }
  const index = world[key];
  function state(node: Node) {
    if (node instanceof HTMLInputElement && node.matches("[type=checkbox],[type=radio]"))
      return node.checked;
    if (node instanceof HTMLSelectElement) return node.selectedIndex;
    if (
      (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) &&
      role(node) === "textbox"
    ) {
      if (node.value.length > maxFieldUnits) return null;
      return node.value;
    }
  }
  function remember(node: Node, label: Element | undefined, charge: (bytes: number) => boolean) {
    if (!index || index.handle !== handle) return;
    const previous = index.nodes.get(node);
    const snapshot = state(node);
    if (snapshot === null || (typeof snapshot === "string" && !charge(snapshot.length * 3))) return;
    if (previous) {
      const saved = index.refs.get(previous);
      if (saved && saved.state === snapshot && saved.label === label) return previous;
      saved?.forget();
    }
    if (index.refs.size >= 5000) return;
    const ref = crypto.randomUUID().replaceAll("-", "");
    const forget = () => {
      index.refs.delete(ref);
      index.nodes.delete(node);
      observer.disconnect();
    };
    const observer = new MutationObserver(forget);
    const edits = { subtree: true, childList: true, characterData: true, attributes: true };
    observer.observe(node, edits);
    if (label) observer.observe(label, edits);
    index.nodes.set(node, ref);
    index.refs.set(ref, { node, state: snapshot, label, observer, forget });
    return ref;
  }
  function sensitive(node: Element) {
    return node.matches(
      '[data-secret],[data-private],[autocomplete*="password" i],[autocomplete*="one-time-code" i],[autocomplete*="cc-" i],[autocomplete*="webauthn" i],[autocomplete*="username" i],[name*="password" i],[name*="secret" i],[name*="token" i],[name*="otp" i],[name*="card" i],[name*="cvc" i],[name*="cvv" i],[id*="password" i],[id*="secret" i],[id*="token" i],[id*="otp" i],[id*="card" i],[id*="cvc" i],[id*="cvv" i]',
    );
  }
  function role(node: Element): Role | undefined {
    if (node instanceof HTMLInputElement) {
      if (node.matches("[type=checkbox]")) return "checkbox";
      if (node.matches("[type=radio]")) return "radio";
      if (node.matches("[type=button],[type=submit],[type=reset]")) return "button";
      if (node.matches(":not([type]),[type=text],[type=search],[type=tel],[type=url]"))
        return "textbox";
      return;
    }
    if (node instanceof HTMLTextAreaElement) return "textbox";
    if (node instanceof HTMLSelectElement) return "combobox";
    if (node instanceof HTMLOptionElement) return "option";
    if (node.matches("button,[role=button]")) return "button";
    if (node.matches("a[href]")) return "link";
    if (node.matches("h1,h2,h3,h4,h5,h6")) return "heading";
    if (node.matches("img")) return "image";
    if (node.matches("li")) return "list item";
    if (node.matches("table")) return "table";
    if (node.matches("tr")) return "row";
    if (node.matches("td,th")) return "cell";
    if (node.matches("dialog")) return "dialog";
  }
  function permitted(node: Element) {
    if (
      !(node instanceof HTMLElement) ||
      !node.isConnected ||
      node.getRootNode() !== document ||
      node.closest(
        "[inert],[hidden],[aria-hidden=true],[aria-disabled=true],[data-secret],[data-private],a[download],a[target]:not([target=_self]),[formtarget]:not([formtarget=_self]),form[target]:not([target=_self]),[contenteditable]",
      ) ||
      node.matches(":disabled") ||
      sensitive(node) ||
      node.isContentEditable ||
      !node.checkVisibility({
        opacityProperty: true,
        visibilityProperty: true,
        contentVisibilityAuto: true,
      }) ||
      ["disc", "circle", "square"].includes(
        getComputedStyle(node).getPropertyValue("-webkit-text-security"),
      )
    )
      return false;
    return ["button", "link", "checkbox", "radio", "textbox", "combobox"].includes(
      role(node) ?? "",
    );
  }
  function hit(node: HTMLElement) {
    if (!permitted(node)) return false;
    node.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
    const rect = node.getBoundingClientRect();
    const x = (Math.max(0, rect.left) + Math.min(innerWidth, rect.right)) / 2;
    const y = (Math.max(0, rect.top) + Math.min(innerHeight, rect.bottom)) / 2;
    const target = document.elementFromPoint(x, y);
    return (
      rect.width > 0 &&
      rect.height > 0 &&
      !!target &&
      target.closest("button,input,textarea,select,a,label,[role=button]") === node
    );
  }
  function available(option: HTMLOptionElement) {
    if (
      option.matches(":disabled,[hidden],[aria-disabled=true]") ||
      option.closest("optgroup[hidden]")
    )
      return false;
    const style = getComputedStyle(option);
    return style.display !== "none" && style.visibility === "visible" && style.opacity !== "0";
  }
  function select(node: HTMLSelectElement, index: number) {
    node.selectedIndex = index;
    node.dispatchEvent(new Event("input", { bubbles: true }));
    node.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  }
  function moveOption(node: HTMLSelectElement, key: string) {
    if (node.multiple || node.options.length > 2499) return false;
    const direction = ["Home", "ArrowDown", "ArrowRight", "PageDown"].includes(key) ? 1 : -1;
    const start =
      key === "Home" ? 0 : key === "End" ? node.options.length - 1 : node.selectedIndex + direction;
    for (let i = start; i >= 0 && i < node.options.length; i += direction) {
      if (available(node.options[i]!)) return i === node.selectedIndex || select(node, i);
    }
    return true;
  }
  function choose(node: HTMLSelectElement, text: string) {
    if (node.multiple || node.options.length > 2499) return false;
    let remaining = 1048576;
    let match = -1;
    for (let i = 0; i < node.options.length; i++) {
      const option = node.options[i]!;
      if (!available(option)) continue;
      if (option.matches('[label]:not([label=""])')) {
        if (!option.matches('[label="' + CSS.escape(text) + '"]')) continue;
      } else {
        const child = option.firstChild;
        if (!child) continue;
        if (!(child instanceof Text) || child.nextSibling || child.length > 400) return false;
        if ((remaining -= child.length * 3) < 0) return false;
        const name = child
          .substringData(0, 400)
          .replace(/[\t\n\f\r ]+/g, " ")
          .trim();
        if (name !== text) continue;
      }
      if (match !== -1) return false;
      match = i;
    }
    return match !== -1 && select(node, match);
  }
  function edit(
    node: HTMLInputElement | HTMLTextAreaElement,
    text: string,
    start: number,
    end: number,
  ) {
    if (node.readOnly || (node instanceof HTMLInputElement && /[\r\n]/.test(text))) return false;
    node.setRangeText(text, start, end, "end");
    node.dispatchEvent(
      new InputEvent("input", {
        data: text,
        inputType: "insertText",
        bubbles: true,
        composed: true,
      }),
    );
    return true;
  }
  function press(key: string) {
    const node = document.activeElement;
    if (!(node instanceof HTMLElement) || (node !== document.body && !hit(node))) return false;
    if (node === document.body && (node.isContentEditable || document.designMode === "on"))
      return false;
    const send = (type: string) =>
      node.dispatchEvent(
        new KeyboardEvent(type, {
          key,
          code: key,
          bubbles: true,
          cancelable: true,
          composed: true,
        }),
      );
    if (send("keydown")) {
      if (document.activeElement !== node || (node !== document.body && !hit(node))) return false;
      if (key === "Tab") {
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
        let after = node === document.body;
        let next: HTMLElement | undefined;
        for (let i = 0; i < 4999; i++) {
          const child = walker.nextNode();
          if (!child) break;
          if (child === node) after = true;
          else if (
            after &&
            child instanceof HTMLElement &&
            child.tabIndex >= 0 &&
            permitted(child)
          ) {
            next = child;
            break;
          }
        }
        if (!next || !hit(next)) return false;
        next.focus();
        if (document.activeElement !== next) return false;
      } else if (
        node instanceof HTMLSelectElement &&
        (key.startsWith("Arrow") || key === "Home" || key === "End" || key.startsWith("Page"))
      ) {
        if (!moveOption(node, key)) return false;
      } else if (
        role(node) === "textbox" &&
        (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement)
      ) {
        const start = node.selectionStart;
        const end = node.selectionEnd;
        if (start === null || end === null) return false;
        if (key === "Enter") {
          if (node instanceof HTMLTextAreaElement) return edit(node, "\n", start, end);
          if (node.form) HTMLFormElement.prototype.requestSubmit.call(node.form);
        } else {
          if (node.value.length > maxFieldUnits) return false;
          const segments = new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(
            node.value,
          );
          const backward = key === "Backspace" || key === "ArrowLeft";
          const adjacent = segments.containing(backward ? start - 1 : end);
          const first = start === end ? adjacent : segments.containing(start);
          const last = start === end ? adjacent : segments.containing(end - 1);
          const from = first?.index ?? start;
          const to = last ? last.index + last.segment.length : end;
          if (key === "Backspace" || key === "Delete") {
            if (from !== to && !edit(node, "", from, to)) return false;
          } else {
            let pos = ["Home", "ArrowUp", "PageUp"].includes(key) ? 0 : node.value.length;
            if (key === "ArrowLeft") pos = from;
            if (key === "ArrowRight") pos = to;
            node.setSelectionRange(pos, pos);
          }
        }
      } else if (key === "Enter" && ["button", "link"].includes(role(node) ?? "")) node.click();
      else if (key === "Home" || key === "End")
        scrollTo(0, key === "Home" ? 0 : document.documentElement.scrollHeight);
      else if (key.startsWith("Page")) scrollBy(0, key === "PageUp" ? -innerHeight : innerHeight);
      else if (key.startsWith("Arrow"))
        scrollBy(
          key === "ArrowLeft" ? -40 : key === "ArrowRight" ? 40 : 0,
          key === "ArrowUp" ? -40 : key === "ArrowDown" ? 40 : 0,
        );
    }
    if (document.activeElement === node && (node === document.body || permitted(node)))
      send("keyup");
    return true;
  }
  function focused(node: HTMLElement, entry: Entry) {
    if (index?.removals.takeRecords().some((record) => record.removedNodes.length)) {
      for (const saved of index.refs.values()) saved.forget();
      return false;
    }
    if (entry.observer.takeRecords().length || entry.state !== state(node)) {
      entry.forget();
      return false;
    }
    return document.activeElement === node && hit(node);
  }
  function perform(input: BrowserActInput, deadline: number) {
    if (Date.now() >= deadline) return "timed_out";
    if (!index || index.handle !== input.document) return "not_found";
    if (navigator.userActivation.isActive) return "not_allowed";
    if (input.action === "scroll") {
      scrollBy({ top: input.direction === "up" ? -innerHeight : innerHeight, behavior: "instant" });
      return "done";
    }
    if (input.action === "press") return press(input.key) ? "done" : "not_allowed";
    if (!("ref" in input)) return "not_allowed";
    const entry = index.refs.get(input.ref);
    const node = entry?.node;
    if (!entry || !node?.isConnected) return "not_found";
    if (entry.state !== state(node)) {
      entry.forget();
      return "not_found";
    }
    if (!(node instanceof HTMLElement) || !hit(node)) return "not_allowed";
    if (input.action === "click") {
      if (node instanceof HTMLSelectElement) return "not_allowed";
      if (role(node) === "textbox") {
        node.focus();
        if (!focused(node, entry)) return "not_allowed";
      }
      node.click();
      return "done";
    }
    if (input.action === "select")
      return node instanceof HTMLSelectElement && choose(node, input.text) ? "done" : "not_allowed";
    if (
      input.action === "type" &&
      (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) &&
      role(node) === "textbox"
    ) {
      node.focus();
      if (!focused(node, entry)) return "not_allowed";
      const start = node.selectionStart;
      const end = node.selectionEnd;
      return start !== null && end !== null && edit(node, input.text, start, end)
        ? "done"
        : "not_allowed";
    }
    return "not_allowed";
  }
  return { remember, role, sensitive, perform };
}
