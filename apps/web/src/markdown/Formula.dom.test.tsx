import { copySelection } from "../test/copy-selection";
import { render, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { TooltipProvider } from "../ui/Tooltip";
import { Markdown } from "./Markdown";

const loaded = vi.fn();
vi.mock("./typeset", async (original) => {
  loaded();
  return original();
});

test("plain words, prices, shell variables, code and unfinished formulas never load KaTeX", async () => {
  const text = [
    "From $5 to $10, $5–$10, $HOME and $PATH, $HOME/$USER, $PATH:$HOME",
    "$ x$ or $x $ or $x$2",
    "Keep $$x$$ and \\[x\\] in a sentence",
    "`$x$ \\(a\\)`",
    "    $$x$$",
    "~~~tex\n\\[x\\]\n~~~",
    "\\(a + b",
    "$x^2 *a* + \\{b",
    "\\[\nx + y",
    "$$\nx + y",
  ];
  const { container } = render(<Markdown formulas streaming text={text.join("\n\n")} />);
  await vi.dynamicImportSettled();
  expect(loaded).not.toHaveBeenCalled();
  for (const line of text.slice(0, 3)) expect(container.textContent).toContain(line);
  expect(
    Array.from(container.querySelectorAll("code"), (node) => node.textContent?.trim()),
  ).toEqual(["$x$ \\(a\\)", "$$x$$", "\\[x\\]"]);
  expect(container.textContent).toContain("\\(a + b");
  expect(container.textContent).toContain("\\[");
  expect(container.textContent).toContain("$x^2 *a* + \\{b");
});

test("a closing delimiter typesets the arriving answer, with each long formula scrolling alone", async () => {
  const { container, rerender } = render(<Markdown formulas streaming text="Area \\(a_1 * b_2" />);
  expect(container.textContent).toBe("Area \\(a_1 * b_2");
  const long = "x+".repeat(80) + "y";
  rerender(
    <Markdown
      formulas
      streaming
      text={`Area \\(a_1 * b_2\\) and $${long}$\n\\[ \\frac{1}{2} \\]\n$$\n${long}\n$$\nDone`}
    />,
  );
  await waitFor(() => expect(container.querySelectorAll(".katex")).toHaveLength(4));
  expect(container.querySelectorAll(".katex-display")).toHaveLength(2);
  expect(container.querySelectorAll(".overflow-x-auto.max-w-full")).toHaveLength(4);
  expect(container.querySelector("mfrac")).toBeTruthy();
  expect(container.querySelector("em")).toBeNull();
  expect(container.textContent).toContain("Done");
});

test("invalid and untrusted TeX stays verbatim, alongside a working formula", async () => {
  const source = [
    "$\\badcommand{a_*b*}$",
    "\\(\\href{https://example.org}{go}\\)",
    "$\\includegraphics{https://example.org/p.png}$",
    "$$\\htmlClass{hidden}{x}$$",
    "\\[\\frac{1}\\]",
  ];
  const { container } = render(<Markdown formulas text={[...source, "$x$"].join("\n\n")} />);
  await vi.dynamicImportSettled();
  expect(container.querySelectorAll(".katex")).toHaveLength(1);
  for (const value of source) expect(container.textContent).toContain(value);
  expect(container.querySelector("a,img,script,.hidden")).toBeNull();
});

test.each(["$HOME/bin:$PATH", "${HOME}/${USER}", "ssh $USER@$HOST", "$USER$HOST"])(
  "shell path %s stays text",
  async (path) => {
    const { container } = render(<Markdown formulas text={path} />);
    await vi.dynamicImportSettled();
    expect(container.textContent).toBe(path);
    expect(container.querySelector(".katex")).toBeNull();
  },
);

test.each([true, false])(
  "shell names leave formatting intact when streaming is %s",
  (streaming) => {
    const { container } = render(
      <Markdown formulas streaming={streaming} text="$MY_VAR **required**" />,
    );
    expect(container.querySelector("strong")?.textContent).toBe("required");
  },
);

test.each([
  ["$a*b*c", "$"],
  ["$x *a* + y", "$"],
  ["$x *a* + \\{b", "$"],
  ["\\(x *a* + \\{b", "\\)"],
  ["$$\nx *a* + \\{b", "\n$$"],
  ["\\[\nx *a* + \\{b", "\n\\]"],
])("preserves %s until the closing delimiter arrives", async (partial, close) => {
  const { container, rerender } = render(<Markdown formulas streaming text={partial} />);
  expect(container.textContent).toBe(partial);
  expect(container.querySelector(".katex,em")).toBeNull();
  rerender(<Markdown formulas streaming text={partial + close} />);
  await waitFor(() => expect(container.querySelector(".katex")).toBeTruthy());
});

test("a display delimiter inside a multiline code span stays code", () => {
  const { container } = render(<Markdown formulas text={"Use `one\n$$x$$\ntwo` here."} />);
  expect(container.querySelector("code")?.textContent).toBe("one $$x$$ two");
  expect(container.querySelectorAll("p")).toHaveLength(1);
});

test.each([
  ["$$", "$$"],
  ["\\[", "\\]"],
])("allows blank lines between aligned rows in %s", async (open, close) => {
  const rows = String.raw`\begin{aligned}
x &= 1 \\

y &= 2
\end{aligned}`;
  const { container } = render(<Markdown formulas text={[open, rows, close].join("\n")} />);
  await vi.dynamicImportSettled();
  expect(container.querySelectorAll(".katex-display mtr")).toHaveLength(2);
});

test("an escaped dollar before the closing pair stays in the formula", async () => {
  const { container } = render(<Markdown formulas text={"$$100\\$$$"} />);
  await vi.dynamicImportSettled();
  expect(container.querySelector(".katex-display .katex-html")?.textContent).toBe("100$");
});

test("copy replaces even part of the rendered math with the delimited source once", async () => {
  const text = "Find $x^2$ and \\( y_1 \\)\n\n$$\n\\frac{a}{b}\n$$\n\nDone";
  const { container } = render(<Markdown formulas text={text} />);
  await waitFor(() => expect(container.querySelectorAll(".katex")).toHaveLength(3));
  expect(copySelection(container.querySelector(".katex .mord")!)).toHaveBeenCalledWith(
    "text/plain",
    "$x^2$",
  );
  expect(copySelection(container.querySelector(".katex-display")!)).toHaveBeenCalledWith(
    "text/plain",
    "$$\n\\frac{a}{b}\n$$",
  );
  expect(copySelection(container)).toHaveBeenCalledWith(
    "text/plain",
    text.replaceAll("\n\n", "\n"),
  );
  expect(copySelection(container.querySelector("p:last-child")!)).not.toHaveBeenCalled();
});

test("copy keeps columns across a formula and a table and within a single row", async () => {
  const text = "Measure $x$\n\nName | Total | Unit\n--- | --- | ---\nOak | 3 | m\nAsh | $x^2$ | m";
  const { container } = render(
    <TooltipProvider>
      <Markdown formulas text={text} />
    </TooltipProvider>,
  );
  await waitFor(() => expect(container.querySelectorAll(".katex")).toHaveLength(2));
  expect(copySelection(container)).toHaveBeenCalledWith(
    "text/plain",
    "Measure $x$\nName\tTotal\tUnit\nOak\t3\tm\nAsh\t$x^2$\tm",
  );
  const row = container.querySelectorAll("tbody tr:last-child td");
  expect(copySelection(row[0]!, row[2]!)).toHaveBeenCalledWith("text/plain", "Ash\t$x^2$\tm");
});

test("a formula in a list stays separate from the code heading and code below it", async () => {
  const { container } = render(
    <TooltipProvider>
      <Markdown formulas text={"- one\n- two $y$\n\n```ts\nconst a = 1;\n```"} />
    </TooltipProvider>,
  );
  await waitFor(() => expect(container.querySelector(".katex")).toBeTruthy());
  expect(copySelection(container)).toHaveBeenCalledWith(
    "text/plain",
    "one\ntwo $y$\nTypeScript\nconst a = 1;",
  );
});

test("copy separates the question, time and answer while keeping inline words together", async () => {
  const { container } = render(
    <>
      <article>
        <div>User question</div>
        <div>
          <time>10:30</time>
          <button>Copy message</button>
        </div>
      </article>
      <Markdown formulas text="Intro **bold** $x^2$ words" />
      <div>Next message</div>
    </>,
  );
  await waitFor(() => expect(container.querySelector(".katex")).toBeTruthy());
  expect(copySelection(container)).toHaveBeenCalledWith(
    "text/plain",
    "User question\n10:30\nIntro bold $x^2$ words\nNext message",
  );
});

test("copy keeps a linked file name beside a formula and drops only the controls", async () => {
  const { container } = render(
    <>
      <div>
        <Markdown formulas text="The sum $x^2$ is in" />
      </div>
      <p>
        See <button className="select-text">src/app.ts</button> at the top.
        <button>Copy message</button>
      </p>
    </>,
  );
  await waitFor(() => expect(container.querySelector(".katex")).toBeTruthy());
  expect(copySelection(container)).toHaveBeenCalledWith(
    "text/plain",
    "The sum $x^2$ is in\nSee src/app.ts at the top.",
  );
});
