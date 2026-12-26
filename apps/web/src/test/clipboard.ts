import { onTestFinished, vi } from "vite-plus/test";

export function clipboardItems() {
  type Contents = Record<string, Blob | Promise<Blob>>;
  class Item {
    readonly data: Contents;
    constructor(data: Contents) {
      this.data = data;
    }
  }
  vi.stubGlobal("ClipboardItem", Item);
  const items: Contents[] = [];
  const write = vi.fn(async (entries: Item[]) => {
    for (const entry of entries) items.push(entry.data);
  });
  const previous = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { write } });
  onTestFinished(() => {
    vi.unstubAllGlobals();
    if (previous) Object.defineProperty(navigator, "clipboard", previous);
    else Reflect.deleteProperty(navigator, "clipboard");
  });
  return { items, write };
}
