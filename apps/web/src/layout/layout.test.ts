import { describe, expect, test } from "vite-plus/test";
import {
  defaultLayout,
  paneSizes,
  sidebarShown,
  parsePanes,
  withSidebar,
  withTools,
  type LayoutState,
} from "./layout";

const wide = { width: 1440, height: 900 };
const narrow = { width: 1000, height: 900 };

function layout(change: Partial<LayoutState>): LayoutState {
  return { ...defaultLayout, ...change };
}

const noPanes = { sidebar: true, tools: false, bottom: false, drawer: null };

describe("layout defaults", () => {
  test("a first start shows the sidebar and hides both panes", () => {
    expect(defaultLayout).toEqual({
      sidebar: true,
      sidebarOver: false,
      tools: false,
      bottom: false,
      sidebarWidth: 296,
      toolsWidth: 480,
      bottomHeight: 240,
      drawer: null,
    });
  });
});

describe("pane sizes", () => {
  test("the default sizes fit a large window", () => {
    const sizes = paneSizes(layout({ tools: true, bottom: true }), wide);
    expect(sizes.toolsWidth).toBe(480);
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
  const both = layout({ tools: true });

  test("the tools pane takes the place of the sidebar, which comes back when it closes", () => {
    expect(sidebarShown(layout({}), narrow)).toBe(true);
    const opened = withTools(layout({}), true);
    expect(sidebarShown(opened, narrow)).toBe(false);
    expect(sidebarShown(withTools(opened, false), narrow)).toBe(true);
    expect(sidebarShown(withTools(layout({ sidebar: false, tools: true }), false), narrow)).toBe(
      false,
    );
  });

  test("the sidebar stays on a page that has no tools pane", () => {
    expect(sidebarShown(both, narrow, false)).toBe(true);
  });

  test("showing the sidebar hides the tools pane", () => {
    expect(withSidebar(both, true, narrow)).toMatchObject({ sidebar: true, tools: false });
    expect(withSidebar(both, true, wide)).toMatchObject({ sidebar: true, tools: true });
  });

  test("both show in a window where their default sizes leave the conversation 400px", () => {
    expect(sidebarShown(both, { width: 296 + 400 + 480, height: 900 })).toBe(true);
    expect(sidebarShown(both, { width: 296 + 400 + 479, height: 900 })).toBe(false);
  });

  test("without the sidebar the tools pane leaves the conversation 560px", () => {
    const wider = { ...both, toolsWidth: 700 };
    expect(paneSizes(wider, { width: 1000, height: 720 }).toolsWidth).toBe(440);
    expect(paneSizes(wider, { width: 999, height: 720 }).toolsWidth).toBe(599);
  });
});

describe("a window too narrow for the sidebar beside the conversation", () => {
  const small = { width: 559, height: 480 };

  test("the sidebar gives way, and comes back in a wider window", () => {
    expect(sidebarShown(layout({}), small)).toBe(false);
    expect(sidebarShown(layout({}), { ...small, width: 560 })).toBe(true);
  });

  test("it opens over the conversation, one of the two panes at a time, and is not what a wide window shows", () => {
    const opened = withSidebar(layout({ sidebar: false, tools: true }), true, small);
    expect(sidebarShown(opened, small)).toBe(true);
    expect(opened).toMatchObject({ sidebar: false, tools: false });
    expect(sidebarShown(withTools(opened, true), small)).toBe(false);
    expect(sidebarShown(withSidebar(opened, false, small), small)).toBe(false);
  });
});

describe("parsing the stored layout", () => {
  test("restores stored values", () => {
    const stored = {
      sidebar: false,
      tools: true,
      bottom: true,
      drawer: "archived",
    };
    expect(parsePanes(JSON.stringify(stored))).toEqual(stored);
  });

  test.each(["not json", "null", "42", '"wide"', "[]", ""])(
    "falls back to the defaults for the stored value %j",
    (stored) => {
      expect(parsePanes(stored)).toEqual(noPanes);
    },
  );

  test("replaces a value that is not valid with its default, one by one", () => {
    expect(parsePanes(JSON.stringify({ sidebar: "yes", tools: true }))).toEqual({
      ...noPanes,
      tools: true,
    });
  });

  test.each([["open"], [true], [42], [["snoozed"]]])(
    "falls back to every drawer closed for the stored drawer %j",
    (drawer) => {
      expect(parsePanes(JSON.stringify({ drawer })).drawer).toBeNull();
    },
  );

  test("restores each drawer", () => {
    expect(parsePanes(JSON.stringify({ drawer: "earlier" })).drawer).toBe("earlier");
    expect(parsePanes(JSON.stringify({ drawer: "snoozed" })).drawer).toBe("snoozed");
    expect(parsePanes(JSON.stringify({ drawer: "archived" })).drawer).toBe("archived");
  });
});
