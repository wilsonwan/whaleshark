import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { TooltipProvider } from "../ui/Tooltip";
import { CodeBlock, copiedFor } from "./CodeBlock";
import { highlight, languageName } from "./highlight";
import { Markdown } from "./Markdown";

afterEach(() => {
  vi.useRealTimers();
  Reflect.deleteProperty(navigator, "clipboard");
});

function draw(element: React.ReactElement) {
  return render(<TooltipProvider>{element}</TooltipProvider>);
}

const coloured = (root: ParentNode) => root.querySelector("pre[data-highlighted]");

/** Waits for highlighting, which loads the highlighter the first time. */
const highlighted = (root: ParentNode) =>
  vi.waitFor(
    () => {
      if (!coloured(root)) throw new Error("Not highlighted yet");
    },
    { timeout: 10_000 },
  );

describe("code blocks", () => {
  test("show the language's name once the highlighter has loaded, or Text with none", async () => {
    const { container } = draw(
      <>
        <CodeBlock lang="ts" text="const a = 1;" highlightable />
        <CodeBlock lang={null} text="plain" highlightable />
      </>,
    );
    await highlighted(container);
    expect(screen.getByText("TypeScript")).toBeTruthy();
    expect(screen.getByText("Text")).toBeTruthy();
    expect(languageName("TS")).toBe("TypeScript");
    expect(languageName("sh")).toBe("Shell");
    expect(languageName("zorblang")).toBe("zorblang");
  });

  test("gain colours by class once highlighted, in the same font, with no style attribute", async () => {
    const { container } = draw(
      <CodeBlock lang="ts" text={'const greeting = "hi"; // say it\n'} highlightable />,
    );
    const pre = container.querySelector("pre")!;
    expect(coloured(container)).toBeNull();
    expect(pre.textContent).toBe('const greeting = "hi"; // say it');
    const classes = pre.className;
    await highlighted(container);
    expect(pre.className).toBe(classes);
    expect(pre.textContent).toBe('const greeting = "hi"; // say it');
    expect(pre.querySelector(".text-syn-kw")?.textContent).toBe("const");
    expect(pre.querySelector(".text-syn-str")?.textContent).toContain("hi");
    expect(pre.querySelector(".text-muted")?.textContent).toContain("say it");
    expect(container.querySelector("[style]")).toBeNull();
  });

  test("an alias or odd case is highlighted as its language", async () => {
    const { container } = draw(
      <>
        <CodeBlock lang="TS" text="let x = 1;" highlightable />
        <CodeBlock lang="sh" text="echo hi" highlightable />
      </>,
    );
    await vi.waitFor(
      () => expect(container.querySelectorAll("pre[data-highlighted]")).toHaveLength(2),
      { timeout: 10_000 },
    );
    expect(container.querySelector(".text-syn-kw")?.textContent).toBe("let");
  });

  test("a language the highlighter does not know is shown without colours", async () => {
    const { container } = draw(<CodeBlock lang="zorblang" text="frob the widgets" highlightable />);
    expect(await highlight("zorblang", "frob the widgets")).toBeNull();
    expect(coloured(container)).toBeNull();
    expect(container.querySelector("pre span")).toBeNull();
    expect(screen.getByText("zorblang")).toBeTruthy();
  });

  test("a long block is highlighted in parts, giving the window turns in between", async () => {
    const lines = Array.from({ length: 1000 }, (_, index) => `const line${index} = ${index};`);
    const turns = vi.spyOn(globalThis, "setTimeout");
    const result = await highlight("ts", lines.join("\n"));
    expect(result).toHaveLength(1000);
    expect(result![999]!.map((token) => token.content).join("")).toBe(lines[999]);
    expect(turns.mock.calls.filter(([, delay]) => delay === 0).length).toBeGreaterThanOrEqual(2);
    turns.mockRestore();
  });

  test("the same block drawn again is coloured at once, without highlighting again", async () => {
    const text = "fn main() {}";
    const first = draw(<CodeBlock lang="rust" text={text} highlightable />);
    await highlighted(first.container);
    const result = await highlight("rust", text);
    first.unmount();
    const again = draw(<CodeBlock lang="rust" text={text} highlightable />);
    expect(coloured(again.container)).not.toBeNull();
    expect(await highlight("rust", text)).toBe(result);
  });

  test("an unclosed fence stays without colours while streaming, and gains them once closed", async () => {
    const open = "Here:\n\n```ts\nconst streamed = 1;\n";
    const { container, rerender } = draw(<Markdown text={open} streaming />);
    await act(() => highlight("ts", "const streamed = 1;"));
    expect(coloured(container)).toBeNull();
    rerender(
      <TooltipProvider>
        <Markdown text={`${open}\`\`\`\n`} streaming />
      </TooltipProvider>,
    );
    await highlighted(container);
  });

  test("an unclosed fence gains colours when the message stops streaming", async () => {
    const open = "```ts\nconst stopped = 2;\n";
    const { container, rerender } = draw(<Markdown text={open} streaming />);
    await act(() => highlight("ts", "const stopped = 2;"));
    expect(coloured(container)).toBeNull();
    rerender(
      <TooltipProvider>
        <Markdown text={open} />
      </TooltipProvider>,
    );
    await highlighted(container);
  });

  test('"Copy code" copies the text, and shows "Copied" for 2 seconds', async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    draw(<CodeBlock lang={null} text={"line one\nline two\n"} highlightable />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Copy code" })));
    expect(writeText).toHaveBeenCalledExactlyOnceWith("line one\nline two");
    expect(screen.getByRole("button", { name: "Copied" })).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(copiedFor - 1));
    expect(screen.getByRole("button", { name: "Copied" })).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(screen.getByRole("button", { name: "Copy code" })).toBeTruthy();
  });

  test('a refused copy does not reject unhandled, and does not show "Copied"', async () => {
    const writeText = vi.fn(() => Promise.reject(new Error("Not allowed")));
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    draw(<CodeBlock lang={null} text="secret" highlightable />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Copy code" })));
    expect(writeText).toHaveBeenCalledOnce();
    expect(screen.queryByRole("button", { name: "Copied" })).toBeNull();
  });

  test("a write the clipboard refuses at once does not throw", async () => {
    const writeText = vi.fn(() => {
      throw new Error("Not allowed");
    });
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    draw(<CodeBlock lang={null} text="secret" highlightable />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Copy code" })));
    expect(screen.queryByRole("button", { name: "Copied" })).toBeNull();
  });

  test("with no clipboard, copying does nothing and does not throw", async () => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
    draw(<CodeBlock lang={null} text="secret" highlightable />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Copy code" })));
    expect(screen.getByRole("button", { name: "Copy code" })).toBeTruthy();
  });
});
