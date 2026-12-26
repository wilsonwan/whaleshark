import { render } from "katex";
import "katex/dist/katex.css";

export function typeset(element: HTMLElement, value: string, display: boolean) {
  const width = value.startsWith("\\") || display ? 2 : 1;
  render(value.slice(width, -width), element, {
    displayMode: display,
    throwOnError: true,
    trust: () => {
      throw new Error("Unsupported command");
    },
    maxSize: 20,
  });
}
