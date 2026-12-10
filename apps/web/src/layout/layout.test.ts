import { describe, expect, test } from "vite-plus/test";
import {
  defaultLayout,
  fitLayout,
  paneSizes,
  parseLayout,
  withSidebar,
  withTools,
  type LayoutState,
} from "./layout";

const wide = { width: 1440, height: 900 };
/** Too narrow for the sidebar, the centre area at 400px and the tools pane at 320px: 1016px. */
const narrow = { width: 1000, height: 900 };

function layout(change: Partial<LayoutState>): LayoutState {
  return { ...defaultLayout, ...change };
}

describe("layout defaults", () => {
  test("a first start shows the sidebar and hides both panes", () => {
    expect(defaultLayout).toEqual({
      sidebar: true,
      tools: false,
      bottom: false,
      toolsWidth: 680,
      bottomHeight: 240,
      drawer: null,
    });
  });
});

describe("pane sizes", () => {
  test("the default sizes fit a large window", () => {
    const sizes = paneSizes(layout({ tools: true, bottom: true }), wide);
    expect(sizes.toolsWidth).toBe(680);
    expect(sizes.bottomHeight).toBe(240);
  });

  test("the tools pane is at most the width that leaves the centre area 400px", () => {
    const withSidebarShown = paneSizes(layout({ tools: true, toolsWidth: 2000 }), wide);
    expect(withSidebarShown.tools).toEqual({ min: 320, max: 1440 - 296 - 400 });
    expect(withSidebarShown.toolsWidth).toBe(744);
    const sidebarHidden = paneSizes(
      layout({ sidebar: false, tools: true, toolsWidth: 2000 }),
      wide,
    );
    expect(sidebarHidden.tools.max).toBe(1040);
    expect(sidebarHidden.toolsWidth).toBe(1040);
  });

  test("the tools pane is at least 320px", () => {
    expect(paneSizes(layout({ toolsWidth: 100 }), wide).toolsWidth).toBe(320);
  });

  test("the bottom pane leaves 200px above it and is at least 120px", () => {
    const tall = paneSizes(layout({ bottomHeight: 2000 }), wide);
    expect(tall.bottom).toEqual({ min: 120, max: 700 });
    expect(tall.bottomHeight).toBe(700);
    expect(paneSizes(layout({ bottomHeight: 10 }), wide).bottomHeight).toBe(120);
  });

  test("the stored size comes back when the window grows again", () => {
    const state = layout({ sidebar: false, tools: true, toolsWidth: 900, bottomHeight: 500 });
    const small = paneSizes(state, { width: 800, height: 600 });
    expect([small.toolsWidth, small.bottomHeight]).toEqual([400, 400]);
    const large = paneSizes(state, wide);
    expect([large.toolsWidth, large.bottomHeight]).toEqual([900, 500]);
  });

  test("in a window below the desktop minimum the panes keep their minimum", () => {
    const sizes = paneSizes(layout({ sidebar: false, tools: true }), { width: 500, height: 250 });
    expect(sizes.toolsWidth).toBe(320);
    expect(sizes.tools.max).toBe(320);
    expect(sizes.bottomHeight).toBe(120);
  });
});

describe("the sidebar and the tools pane in a narrow window", () => {
  test("showing the tools pane hides the sidebar", () => {
    expect(withTools(layout({}), true, narrow)).toMatchObject({ tools: true, sidebar: false });
  });

  test("showing the sidebar hides the tools pane", () => {
    expect(withSidebar(layout({ sidebar: false, tools: true }), true, narrow)).toMatchObject({
      sidebar: true,
      tools: false,
    });
  });

  test("both can be shown in a window wide enough", () => {
    expect(withTools(layout({}), true, { width: 1016, height: 900 })).toMatchObject({
      tools: true,
      sidebar: true,
    });
    expect(withSidebar(layout({ sidebar: false, tools: true }), true, wide)).toMatchObject({
      sidebar: true,
      tools: true,
    });
  });

  test("a window that becomes too narrow while both are shown hides the sidebar", () => {
    const both = layout({ tools: true });
    expect(fitLayout(both, wide)).toBe(both);
    expect(fitLayout(both, narrow)).toMatchObject({ sidebar: false, tools: true });
  });

  test("hiding either one never needs the other hidden", () => {
    expect(withTools(layout({ tools: true }), false, narrow)).toMatchObject({
      sidebar: true,
      tools: false,
    });
  });
});

describe("parsing the stored layout", () => {
  test("restores stored values", () => {
    const stored = {
      sidebar: false,
      tools: true,
      bottom: true,
      toolsWidth: 500,
      bottomHeight: 300,
      drawer: "archived",
    };
    expect(parseLayout(JSON.stringify(stored))).toEqual(stored);
  });

  test.each(["not json", "null", "42", '"wide"', "[]", ""])(
    "falls back to the defaults for the stored value %j",
    (stored) => {
      expect(parseLayout(stored)).toEqual(defaultLayout);
    },
  );

  test("replaces a value that is not valid with its default, one by one", () => {
    expect(
      parseLayout(
        JSON.stringify({ sidebar: "yes", tools: true, toolsWidth: "wide", bottomHeight: null }),
      ),
    ).toEqual({ ...defaultLayout, tools: true });
  });

  test.each([["open"], [true], [42], [["snoozed"]]])(
    "falls back to both drawers closed for the stored drawer %j",
    (drawer) => {
      expect(parseLayout(JSON.stringify({ drawer })).drawer).toBeNull();
    },
  );

  test("restores either drawer", () => {
    expect(parseLayout(JSON.stringify({ drawer: "snoozed" })).drawer).toBe("snoozed");
    expect(parseLayout(JSON.stringify({ drawer: "archived" })).drawer).toBe("archived");
  });

  test("clamps a stored size below its minimum", () => {
    expect(parseLayout(JSON.stringify({ toolsWidth: 10, bottomHeight: -5 }))).toMatchObject({
      toolsWidth: 320,
      bottomHeight: 120,
    });
  });
});
