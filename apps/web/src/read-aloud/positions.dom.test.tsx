import { act, fireEvent, render, screen } from "@testing-library/react";
import { mediaFeature } from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import { Markdown, ProjectLinkContext, projectLink } from "../markdown";
import { ProjectLink, ProjectLinks } from "../missions";
import { ok } from "../sessions";
import { createAgentSource } from "../test/agents";
import { renderApp } from "../test/app";
import { createMockFilesSource, setup } from "../test/files";
import { openSession } from "../test/git";
import { projectsSource } from "../test/missions";
import { session } from "../test/sessions";
import { agentItem } from "../test/timeline";
import { selectedStart, wordRange } from "./positions";
import { spokenUnits } from "./speech";

const project = "Qa2Ws3Ed4Rf5Tg6Yh7Uj8_";

test.each([
  ["[the retry code](src/pay/retry.ts#L3)", /the retry code\s*:3/],
  ["[retry](src/pay/retry.ts) and [other](src/old/retry.ts)", /other.*src\/old/],
  ["![At dusk](<out/a b.png>)", /Open picture, At dusk/],
])("words after %s stay aligned when the answer shows its buttons", async (inline, name) => {
  const { source } = setup({
    "src/pay/retry.ts": { text: "new" },
    "src/old/retry.ts": { text: "old" },
  });
  vi.spyOn(source, "readPicture").mockResolvedValue(ok("data:image/png;base64,AAAA"));
  const text = `Look at ${inline}, **so** payments work again today.`;
  await openSession("s1");
  await act(async () => source.write("s1", agentItem(1, text)));
  const button = await screen.findByRole("button", { name });
  const article = button.closest("article")!;
  const leaf = button.closest("[data-leaf]")!;
  const units = spokenUnits(text, true);
  const unit = units[0]!;
  const offset = unit.text.indexOf("so payments");
  const words = unit.words!.filter((word) => word.start >= offset);
  expect(words.map((word) => wordRange(leaf, word)?.toString())).toEqual([
    "so",
    "payments",
    "work",
    "again",
    "today",
  ]);
  const selection = document.createRange();
  selection.selectNodeContents(leaf.querySelector("strong")!);
  expect(selectedStart(article, units, selection)).toEqual({ unit: 0, offset });
});

test.each(["lake.webm", "lake.wav"])(
  "the player for %s leaves words in the next table cell aligned",
  async (name) => {
    const text = `| File | Description |
| --- | --- |
| ${name} | waves **reach** the shore |`;
    const source = createAgentSource({
      features: [mediaFeature],
      sessions: [session("s1")],
      timelines: { s1: [agentItem(1, text)] },
    });
    vi.spyOn(source, "openMedia").mockResolvedValue(
      ok({ url: "blob:" + name, save: async () => true, close() {} }),
    );
    const files = createMockFilesSource({ [name]: { hidden: "binary", size: 42 } });
    renderApp({ source, files });
    await openSession("s1");
    const player = await screen.findByLabelText(name);
    Object.defineProperty(player, "duration", { value: 12 });
    fireEvent.loadedMetadata(player);
    const row = player.closest("tr")!;
    expect(row.textContent).toContain("0:00 / 0:12");
    const article = row.closest("article")!;
    const units = spokenUnits(text, true);
    const unit = units[1]!;
    expect(unit.words!.map((word) => wordRange(row, word)?.toString())).toEqual([
      ...name.split("."),
      "waves",
      "reach",
      "the",
      "shore",
    ]);
    const selection = document.createRange();
    selection.selectNodeContents(row.querySelector("strong")!);
    expect(selectedStart(article, units, selection)).toEqual({
      unit: 1,
      offset: unit.text.indexOf("reach"),
    });
    selection.selectNodeContents(screen.getByText("0:00 / 0:12"));
    expect(selectedStart(article, units, selection)).toBeUndefined();
  },
);

test.each(["$E=mc^2$", projectLink(project)])(
  "highlighting and selecting repeated words after %s use the displayed occurrences",
  async (inline) => {
    const text = `When ${inline} holds, the energy follows the **energy**.`;
    const source = projectsSource([{ name: project, title: "Summer" }]);
    const { container } = render(
      <article>
        <div data-body>
          <ProjectLinks source={source}>
            <ProjectLinkContext.Provider value={ProjectLink}>
              <Markdown formulas text={text} />
            </ProjectLinkContext.Provider>
          </ProjectLinks>
        </div>
      </article>,
    );
    await vi.dynamicImportSettled();
    const article = container.querySelector("article")!;
    const leaf = article.querySelector("[data-leaf]")!;
    if (inline.startsWith("$")) expect(leaf.querySelector(".katex")).toBeTruthy();
    else expect(leaf.querySelector("button")?.textContent).toBe("Summer");
    const units = spokenUnits(text, true);
    const unit = units[0]!;
    const ranges = unit.words!.filter((word) => word.start >= unit.text.indexOf("holds"));
    expect(ranges.map((word) => wordRange(leaf, word)?.toString())).toEqual([
      "holds",
      "the",
      "energy",
      "follows",
      "the",
      "energy",
    ]);
    const selection = document.createRange();
    selection.selectNodeContents(leaf.querySelector("strong")!);
    expect(selectedStart(article, units, selection)).toEqual({
      unit: 0,
      offset: unit.text.lastIndexOf("energy"),
    });
  },
);
