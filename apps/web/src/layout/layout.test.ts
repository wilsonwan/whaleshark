import { describe, expect, test } from "vite-plus/test";
import {
  defaultLayout,
  paneSizes,
  sidebarShown,
  parsePanes,
  projectPaneSize,
  projectSide,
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

describe("pane sizes", () => {
  test.each([
    [1280, 296],
    [1920, 296],
    [2240, 336],
    [2560, 376],
    [3840, 420],
    [5120, 420],
  ])("only the default sidebar grows at %i pixels", (width, expected) => {
    const window = { width, height: 1080 };
    const sizes = paneSizes(layout({ tools: true }), window);
    expect(sizes.sidebarWidth).toBe(expected);
    expect(sizes.toolsWidth).toBe(480);
    expect(sizes.tools.max).toBe(width - expected - 400);
    for (const sidebarWidth of [260, 512]) {
      expect(paneSizes(layout({ sidebarWidth }), window).sidebarWidth).toBe(sidebarWidth);
    }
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

  test("the bottom pane leaves 400px above it and is at least 120px", () => {
    expect(paneSizes(layout({ bottom: true }), { width: 960, height: 540 }).bottomHeight).toBe(140);
    const tall = paneSizes(layout({ bottomHeight: 2000 }), wide);
    expect(tall.bottom).toEqual({ min: 120, max: 500 });
    expect(tall.bottomHeight).toBe(500);
    expect(paneSizes(layout({ bottomHeight: 10 }), wide).bottomHeight).toBe(120);
  });

  test("the stored size comes back when the window grows again", () => {
    const state = layout({ sidebar: false, tools: true, toolsWidth: 900, bottomHeight: 500 });
    const small = paneSizes(state, { width: 800, height: 600 });
    expect([small.toolsWidth, small.bottomHeight]).toEqual([400, 200]);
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

  test("widening the sidebar borrows room from Tools up to the resize limit", () => {
    const window = { width: 1100, height: 720 };
    const max = paneSizes(both, window).sidebar.max;
    expect(sidebarShown({ ...both, sidebarWidth: 220 }, { ...window, width: 960 })).toBe(false);
    for (const sidebarWidth of [220, 249, max]) {
      const state = { ...both, sidebarWidth };
      expect(sidebarShown(state, window)).toBe(true);
      expect(paneSizes(state, window).toolsWidth).toBe(Math.min(480, 700 - sidebarWidth));
    }
  });

  test("both show when the default sidebar and minimum Tools width leave the conversation 400px", () => {
    expect(sidebarShown(both, { width: 296 + 400 + 320, height: 900 })).toBe(true);
    expect(sidebarShown(both, { width: 296 + 400 + 319, height: 900 })).toBe(false);
  });

  test("without the sidebar the tools pane leaves the conversation 560px", () => {
    const wider = { ...both, toolsWidth: 700 };
    expect(paneSizes(wider, { width: 1000, height: 720 }).toolsWidth).toBe(440);
    expect(paneSizes(wider, { width: 999, height: 720 }).toolsWidth).toBe(599);
  });
});

describe("a window too narrow for the sidebar beside the conversation", () => {
  const small = { width: 559, height: 480 };

  test("it opens over the conversation, one of the two panes at a time, and is not what a wide window shows", () => {
    const opened = withSidebar(layout({ sidebar: false, tools: true }), true, small);
    expect(sidebarShown(opened, small)).toBe(true);
    expect(opened).toMatchObject({ sidebar: false, tools: false });
    expect(sidebarShown(withTools(opened, true), small)).toBe(false);
    expect(sidebarShown(withSidebar(opened, false, small), small)).toBe(false);
  });
});

describe("parsing the stored layout", () => {
  test("falls back to the defaults for a stored value that is no object", () => {
    expect(parsePanes("null")).toEqual(noPanes);
  });

  test("replaces a value that is not valid with its default, one by one", () => {
    expect(parsePanes(JSON.stringify({ sidebar: "yes", tools: true, drawer: "open" }))).toEqual({
      ...noPanes,
      tools: true,
    });
  });
});

describe("the pane of a project", () => {
  /** The widths of the sidebar, the chat and the pane as they are drawn. */
  function drawn(width: number, share = 0.4, change: Partial<LayoutState> = {}) {
    const window = { width, height: 900 };
    const state = layout(change);
    const isBeside = width >= 640 && sidebarShown(state, window, true, projectSide);
    const sidebar = isBeside ? paneSizes(state, window, true, projectSide).sidebarWidth : 0;
    const { room, width: pane } = projectPaneSize(state, window, share);
    return [sidebar, room - pane, pane];
  }

  test.each([
    [2560, 376, 1301, 867],
    [1920, 296, 965, 643],
    [1400, 296, 653, 435],
    [1100, 296, 473, 315],
    [925, 296, 333, 280],
    [920, 296, 328, 280],
    [919, 0, 537, 358],
    [800, 0, 466, 310],
    [640, 0, 336, 280],
  ])("in a window of %i px sidebar, chat and pane are %i, %i and %i px wide", (...widths) => {
    const [width, ...expected] = widths;
    expect(drawn(width)).toEqual(expected);
  });

  test.each([600, 420])("in a window of %i px the sidebar lies over the page", (width) => {
    const window = { width, height: 900 };
    expect(sidebarShown(layout({}), window, true, projectSide)).toBe(false);
    expect(sidebarShown(layout({ sidebarOver: true }), window, true, projectSide)).toBe(true);
  });

  test("chat and pane keep their smallest widths, whatever share is kept", () => {
    expect(drawn(1400, 0.01)).toEqual([296, 808, 280]);
    expect(drawn(1400, 0.99)).toEqual([296, 320, 768]);
    expect(drawn(640, 0.99)).toEqual([0, 320, 296]);
  });

  test("a kept share follows the window and comes back when that grows again", () => {
    expect(drawn(1920, 0.6)).toEqual([296, 643, 965]);
    expect(drawn(925, 0.6)).toEqual([296, 320, 293]);
    expect(drawn(1920, 0.6)).toEqual([296, 643, 965]);
  });

  test.each([1920, 1400, 1100, 800])("half of the room gives equal widths at %i px", (width) => {
    const [, chat, pane] = drawn(width, 0.5);
    expect(Math.abs(chat! - pane!)).toBeLessThanOrEqual(1);
  });

  test("a wider sidebar first shrinks to its usual width", () => {
    const change = { sidebarWidth: 420 };
    expect(drawn(1100, 0.4, change)).toEqual([420, 384, 280]);
    expect(drawn(925, 0.4, change)[0]).toBe(301);
    expect(drawn(920, 0.4, change)[0]).toBe(296);
    expect(drawn(919, 0.4, change)[0]).toBe(0);
  });

  test("the sidebar stays where only the chat stands beside it", () => {
    expect(sidebarShown(layout({}), { width: 800, height: 900 }, false, projectSide)).toBe(true);
  });
});
