/*
  The live view of a page. The desktop shell gives `<webview>` a document and a process of its
  own. The view keeps running while its element moves from one connected place to another with
  `moveBefore`, and starts again if it ever leaves the document. So between places it waits in a
  hidden one.
*/

/*
  A press in the page never reaches this document, which only sees its element take the focus. So
  that is told as a press, and an open menu or popover closes.
*/
const pressEvents = ["pointerdown", "mousedown", "click"] as const;

function pressed(this: HTMLElement) {
  for (const type of pressEvents) this.dispatchEvent(new PointerEvent(type, { bubbles: true }));
}

let waiting: HTMLElement | undefined;

function waitingPlace() {
  if (!waiting?.isConnected) {
    waiting = document.createElement("div");
    waiting.inert = true;
    waiting.className = "pointer-events-none invisible fixed inset-0 -z-10 overflow-hidden";
    document.body.append(waiting);
  }
  return waiting;
}

export class Surface {
  readonly element = document.createElement("webview");
  constructor(url: string, name: string) {
    this.element.setAttribute("partition", "agent-pages");
    this.element.setAttribute("src", url);
    this.element.className = "flex size-full";
    this.element.addEventListener("focus", pressed);
    this.rename(name);
  }
  rename(name: string) {
    this.element.setAttribute("aria-label", name);
  }
  move(place: HTMLElement | undefined) {
    const next = place ?? waitingPlace();
    if (this.element.parentNode === next) return;
    if (this.element.isConnected && "moveBefore" in next) next.moveBefore(this.element, null);
    else next.append(this.element);
  }
  leave(place: HTMLElement) {
    if (this.element.parentNode === place) this.move(undefined);
  }
  remove() {
    this.element.remove();
  }
}
