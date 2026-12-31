export const labels = {
  background: "Background",
  surface: "Surface",
  text: "Text",
  accent: "Accent",
  border: "Border",
  selection: "Sidebar selection",
};

export type ColourRole = keyof typeof labels;

function active(element: Element, variant: string) {
  if (variant === "aria-[current=page]") return element.getAttribute("aria-current") === "page";
  if (variant.startsWith("aria-")) return element.getAttribute(variant) === "true";
  if (variant.startsWith("data-")) return element.hasAttribute(variant);
  if (variant.startsWith("not-data-")) return !element.hasAttribute(variant.slice(4));
  if (variant === "group-hover/card") return !!element.closest(".group\\/card:hover");
  if (variant === "hover" || variant === "focus" || variant === "focus-within")
    return element.matches(":" + variant);
  return false;
}

function token(name: string, inWindow: boolean): ColourRole | undefined {
  if (/^accent(?:-|$)/.test(name) || name === "user-msg") return "accent";
  if (/^line(?:-|$)/.test(name)) return "border";
  if (["primary", "muted", "subtle"].includes(name)) return "text";
  if (name === "window") return "background";
  if (name === "chosen") return inWindow ? "selection" : "surface";
  if (name === "hover" || name === "fill") return inWindow ? "background" : "surface";
  if (/^(sheet|float|control|control-hover|control-chosen|fill-strong|bar-track)$/.test(name))
    return "surface";
}

function roles(element: Element) {
  const inWindow =
    element.parentElement
      ?.closest(".bg-window,.bg-sheet,.bg-float,.floating-layer,.bg-fill,.bg-user-msg")
      ?.classList.contains("bg-window") ?? false;
  const floating = element.classList.contains("floating-layer");
  let background: ColourRole | undefined = floating ? "surface" : undefined;
  let foreground: ColourRole | undefined = floating ? "text" : undefined;
  let border: ColourRole | undefined = floating ? "border" : undefined;
  let fixed = false;
  for (const word of element.classList) {
    const parts = word.split(":");
    const utility = parts.pop()!.replace(/!$|\/\d+$/g, "");
    const match = /^(bg|text|fill|stroke|border|ring|outline)-([a-z-]+)$/.exec(utility);
    if (!match || !parts.every((variant) => active(element, variant))) continue;
    const [, property, name] = match;
    const role = token(name!, inWindow);
    if (!role) {
      if (/^(?:error|working|done|appr-|diff-|syn-|github-|look-|mark)/.test(name!)) fixed = true;
      continue;
    }
    if (property === "bg") background = role;
    else if (property === "text" || property === "fill" || property === "stroke") foreground = role;
    else if (property === "border" || parts.length) border = role;
  }
  const style = element.getAttribute("style") ?? "";
  if (
    /(?:^|;)\s*(?:background(?:-color)?|color|fill|stroke)\s*:\s*(?!\s|var\(|currentColor|inherit|transparent)/i.test(
      style,
    )
  )
    fixed = true;
  for (const [, field, variable] of style.matchAll(
    /(?:^|;)\s*(background(?:-color)?|color|border-color|fill|stroke)\s*:\s*var\(--([\w-]+)\)/g,
  )) {
    const name = variable!
      .replace(/^bg-window-hover$/, "window")
      .replace(/^bg-|^text-/, "")
      .replace(/^border-(subtle|strong)$/, "line")
      .replace(/^user-msg-bg$/, "user-msg");
    const role = variable === "bg-window-chosen" ? "selection" : token(name, inWindow);
    if (field!.startsWith("background")) background = role;
    else if (field === "border-color") border = role;
    else foreground = role;
    if (!role) fixed = true;
  }
  if (element.matches('[data-region="sidebar"]')) background = "background";
  if (element.matches("[data-row-id].bg-chosen")) background = "selection";
  return { background, foreground, border, fixed };
}

const outside = "[data-theme-editor],.sr-only,[hidden],[inert],[data-closed]";

export function inspectColour(element: Element, x?: number, y?: number): ColourRole | undefined {
  if (element.closest(outside)) return;
  const row = element.closest("[data-row-id]");
  if (row?.classList.contains("bg-chosen")) return "selection";
  if (row?.classList.contains("bg-accent-soft")) return "accent";
  const text = paintsText(element);
  for (let node: Element | null = element; node; node = node.parentElement) {
    const { background, foreground, border, fixed } = roles(node);
    if (fixed) return;
    if (border && x !== undefined && y !== undefined) {
      const box = node.getBoundingClientRect();
      const edge = Math.min(x - box.left, box.right - x, y - box.top, box.bottom - y);
      if (box.width && box.height && edge >= 0 && edge <= 3) return border;
    }
    if (node !== element && text && !node.matches("button,a,[role=button]")) {
      if (foreground) return foreground;
      continue;
    }
    const role = background ?? foreground ?? border;
    if (role) return role;
  }
  return text ? "text" : undefined;
}

function paintsText(node: Element) {
  return (
    node.matches("svg,input,textarea") ||
    [...node.childNodes].some(
      (child) => child.nodeType === Node.TEXT_NODE && child.textContent?.trim(),
    )
  );
}

function uses(element: Element, wanted: ColourRole) {
  const { background, foreground, border, fixed } = roles(element);
  if (background === wanted || border === wanted) return true;
  if (foreground === wanted && (paintsText(element) || element.matches("button,a"))) return true;
  if (fixed || foreground || !paintsText(element)) return false;
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const inherited = roles(parent);
    if (inherited.fixed) return false;
    if (inherited.foreground) return inherited.foreground === wanted;
  }
  return wanted === "text";
}

export interface Area {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function visibleUses(role: ColourRole) {
  const areas: Area[] = [];
  const styles = new Map<Element, CSSStyleDeclaration>();
  for (const node of document.body.querySelectorAll("*")) {
    if (node.closest(outside) || node.parentElement?.closest("svg")) continue;
    if (node.classList.contains("bg-window") && node.querySelector('[data-region="sidebar"]'))
      continue;
    const rect = node.getBoundingClientRect();
    let left = Math.max(0, rect.left);
    let top = Math.max(0, rect.top);
    let right = Math.min(window.innerWidth, rect.right);
    let bottom = Math.min(window.innerHeight, rect.bottom);
    if (right <= left || bottom <= top || !uses(node, role)) continue;
    for (let parent: Element | null = node; parent; parent = parent.parentElement) {
      const style = styles.get(parent) ?? getComputedStyle(parent);
      styles.set(parent, style);
      if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
        right = left;
        break;
      }
      if (
        parent === node ||
        !/(hidden|clip|scroll|auto)/.test(style.overflow + style.overflowY + style.overflowX)
      )
        continue;
      const clip = parent.getBoundingClientRect();
      left = Math.max(left, clip.left);
      top = Math.max(top, clip.top);
      right = Math.min(right, clip.right);
      bottom = Math.min(bottom, clip.bottom);
    }
    if (right > left && bottom > top)
      areas.push({ x: left, y: top, width: right - left, height: bottom - top });
  }
  return areas;
}
