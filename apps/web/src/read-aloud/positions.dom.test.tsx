import { render } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { Markdown, ProjectLinkContext, projectLink } from "../markdown";
import { ProjectLink, ProjectLinks } from "../missions";
import { projectsSource } from "../test/missions";
import { selectedStart, wordRange } from "./positions";
import { spokenUnits } from "./speech";

const project = "Qa2Ws3Ed4Rf5Tg6Yh7Uj8_";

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
