import { createAgentSource, deferred } from "../test/agents";
import { useFastClock } from "../test/fast-clock";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { renderApp } from "../test/app";
import { openSession } from "../test/git";
import { sessionDraft } from "../composer";
import { session } from "../test/sessions";
import { writeSavedSetting } from "../saved-settings";
import * as fonts from "./fonts";
import type { Outcome } from "../sessions";
import type { Params, Result } from "@whaleshark/protocol";

type Reply = Outcome<Result<"mcp.app">>;

const initialize = {
  protocolVersion: "2026-01-26",
  appInfo: { name: "Notes", version: "1" },
  appCapabilities: {},
};

async function load(first?: Reply | Promise<Reply>) {
  let hide = () => {};
  let show = () => {};
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: (items: { isIntersecting: boolean }[]) => void) {
        hide = () => callback([{ isIntersecting: false }]);
        show = () => callback([{ isIntersecting: true }]);
      }
      observe() {}
      disconnect() {
        show = hide = () => {};
      }
      unobserve() {}
    },
  );
  const app = "aab164ff-c062-4f74-9def-947abd645e13";
  const input = { id: 1 };
  const result = { content: [{ type: "text", text: "Blue" }] };
  const request = vi.fn(async ({ call }: Params<"mcp.app">): Promise<Reply> => ({
    ok: true,
    value: call
      ? call.name === "save" && !call.approval
        ? { confirm: "ed450361-135e-449b-a8a1-b068fc40cc5d" }
        : { result }
      : {
          input,
          result,
          html: "<p>Blue</p>",
          csp: {
            resourceDomains: ["https://assets.example", "https://bad.example; connect-src *"],
          },
        },
  }));
  if (first) request.mockReturnValueOnce(Promise.resolve(first));
  const source = createAgentSource({
    sessions: [session("s1")],
    timelines: {
      s1: [
        {
          kind: "tool",
          id: "t",
          time: 1,
          status: "done",
          duration: 1,
          tool: {
            kind: "other",
            name: "notes.show",
            app,
            input: null,
            output: "Blue",
            summary: null,
            outputTruncated: false,
          },
        },
      ],
    },
  });
  renderApp({ source: Object.assign(source, { mcpApp: request }) });
  await openSession("s1");
  expect(request).not.toHaveBeenCalled();
  act(show);
  return { request, source, input, result, app, hide, show };
}
async function setup() {
  const { request, source, input, result, app, hide, show } = await load();
  const frame = await screen.findByTitle<HTMLIFrameElement>("notes.show");
  expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
  const target = frame.contentWindow!;
  const send = vi.spyOn(target, "postMessage").mockImplementation(() => {});
  const receive = async (method: string, params: unknown = {}, id?: number) =>
    act(async () => {
      window.dispatchEvent(
        new MessageEvent("message", {
          source: target,
          origin: "null",
          data: { jsonrpc: "2.0", method, params, ...(id && { id }) },
        }),
      );
    });
  await receive("ui/notifications/sandbox-proxy-ready");
  expect(send.mock.calls[0]![0].params.html).toContain("https://assets.example");
  expect(send.mock.calls[0]![0].params.html).not.toContain("bad.example");
  return { receive, request, source, send, frame, input, result, app, hide, show };
}
test("Minimal keeps the interactive card in place while its call opens with the turn", async () => {
  act(() => writeSavedSetting("reader.mode", "Minimal"));
  const { request } = await load();
  const card = await screen.findByTitle("notes.show");
  fireEvent.click(screen.getByRole("button", { name: "Show steps" }));
  expect(screen.getByRole("button", { name: "notes.show, done" })).toBeTruthy();
  expect(screen.getByTitle("notes.show")).toBe(card);
  fireEvent.click(screen.getByRole("button", { name: "Hide steps" }));
  expect(screen.getByTitle("notes.show")).toBe(card);
  expect(request).toHaveBeenCalledTimes(1);
});

test("a view that expired is distinct from a server that is away", async () => {
  const { request, source } = await load({ ok: true, value: { gone: true } });
  expect(await screen.findByText("This app can no longer be shown.")).toBeTruthy();
  act(() => source.reconnect());
  expect(request).toHaveBeenCalledTimes(1);
});
test("scrolling back retries a failed load only after the pending request finishes", async () => {
  const first = deferred<Reply>();
  const { request, hide, show } = await load(first.promise);
  act(hide);
  act(show);
  await act(async () => first.resolve({ ok: true, value: {} }));
  expect(request).toHaveBeenCalledTimes(1);
  expect(screen.getByText("The MCP server is away.")).toBeTruthy();
  act(hide);
  act(show);
  expect(request).toHaveBeenCalledTimes(2);
  expect(await screen.findByTitle("notes.show")).toBeTruthy();
});
test("a reply from the previous connection cannot replace the loaded app", async () => {
  const first = deferred<Reply>();
  const { request, source } = await load(first.promise);
  act(() => source.reconnect());
  const frame = await screen.findByTitle("notes.show");
  await act(async () => first.resolve({ ok: true, value: {} }));
  expect(request).toHaveBeenCalledTimes(2);
  expect(frame.isConnected).toBe(true);
});
test("a failed app loads when the step comes back into view", async () => {
  const { request, source, hide, show, app } = await load({ ok: true, value: {} });
  expect(await screen.findByText("The MCP server is away.")).toBeTruthy();
  act(hide);
  act(() => source.reconnect());
  expect(request).toHaveBeenCalledTimes(1);
  act(show);
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  expect(request).toHaveBeenLastCalledWith({ session: "s1", app });
  expect(await screen.findByTitle("notes.show")).toBeTruthy();
});
test("a visible app retries when the connection returns and stops once loaded", async () => {
  const { request, source } = await load({ ok: false, failure: { message: "Disconnected" } });
  expect(await screen.findByText("The MCP server is away.")).toBeTruthy();
  act(source.disconnect);
  act(() => source.reconnect());
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  const frame = await screen.findByTitle("notes.show");
  act(() => source.reconnect());
  expect(request).toHaveBeenCalledTimes(2);
  expect(frame.isConnected).toBe(true);
});
test("a timed-out view retries inline after leaving full screen and scrolling back", async () => {
  useFastClock();
  const { receive, frame, hide, show, request } = await setup();
  await receive("ui/initialize", {}, 1);
  Object.defineProperty(document, "fullscreenElement", {
    configurable: true,
    value: frame.parentElement,
  });
  try {
    fireEvent(document, new Event("fullscreenchange"));
    expect(screen.getByText("Exit full screen")).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(10001);
    });
  } finally {
    Reflect.deleteProperty(document, "fullscreenElement");
  }
  fireEvent(document, new Event("fullscreenchange"));
  expect(frame.isConnected).toBe(false);
  expect(screen.getByText("The MCP server is away.")).toBeTruthy();
  expect(request).toHaveBeenCalledTimes(1);
  act(hide);
  act(show);
  const retry = await screen.findByTitle("notes.show");
  expect(request).toHaveBeenCalledTimes(2);
  const enter = vi.fn();
  retry.parentElement!.requestFullscreen = enter;
  fireEvent.click(screen.getByText("Full screen"));
  expect(enter).toHaveBeenCalledOnce();
});
test("an app below a completed step loads in view, follows the theme and asks before a write", async () => {
  useFastClock();
  const { receive, request, source, send, frame, input, result, app } = await setup();
  await receive("ui/initialize", initialize, 1);
  await receive("tools/call", { name: "read" }, 15);
  expect(send).toHaveBeenCalledWith(
    { jsonrpc: "2.0", id: 15, error: { code: -32601, message: "Not allowed." } },
    "*",
  );
  expect(request).toHaveBeenCalledTimes(1);
  await receive("ui/notifications/initialized");
  act(() => {
    vi.advanceTimersByTime(10001);
  });
  expect(frame.isConnected).toBe(true);
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({
      method: "ui/notifications/tool-input",
      params: { arguments: input },
    }),
    "*",
  );
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({ method: "ui/notifications/tool-result", params: result }),
    "*",
  );
  act(() => writeSavedSetting("theme", "light"));
  act(() => writeSavedSetting("theme", "dark"));
  await waitFor(() =>
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "ui/notifications/host-context-changed",
        params: expect.objectContaining({ theme: "dark" }),
      }),
      "*",
    ),
  );
  await receive("ui/notifications/size-changed", { height: 99999 });
  expect(frame.style.height).toBe("640px");
  await receive("tools/call", { name: "save", server: "other" }, 2);
  await receive("tools/call", { name: "read", arguments: 42 }, 3);
  await receive("x".repeat(129), {}, 14);
  expect(send).toHaveBeenCalledWith(
    { jsonrpc: "2.0", id: 14, error: { code: -32600, message: "Invalid request." } },
    "*",
  );
  expect(request).toHaveBeenCalledTimes(1);
  await receive("tools/call", { name: "read" }, 4);
  expect(send).toHaveBeenCalledWith({ jsonrpc: "2.0", id: 4, result }, "*");
  const slow = deferred<Awaited<ReturnType<typeof request>>>();
  request.mockReturnValueOnce(slow.promise);
  await receive("tools/call", { name: "read" }, 10);
  await receive("tools/call", { name: "read" }, 11);
  expect(send).toHaveBeenCalledWith({ jsonrpc: "2.0", id: 11, result }, "*");
  await act(async () => slow.resolve({ ok: true, value: { result } }));
  expect(send).toHaveBeenCalledWith({ jsonrpc: "2.0", id: 10, result }, "*");
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  await receive("ui/open-link", { url: "javascript:alert(1)" }, 5);
  expect(screen.queryByText("Open this link?")).toBeNull();
  await receive("ui/open-link", { url: "https://example.org/report" }, 6);
  expect(screen.getByText("https://example.org/report")).toBeTruthy();
  await receive("ui/notifications/size-changed", { height: 200 });
  await receive("ui/notifications/size-changed", { height: 300 });
  expect.soft(frame.style.height).toBe("640px");
  act(() => {
    vi.advanceTimersByTime(499);
  });
  fireEvent.click(screen.getByRole("button", { name: "Allow" }));
  expect(open).not.toHaveBeenCalled();
  act(() => {
    vi.advanceTimersByTime(500);
  });
  fireEvent.click(screen.getByRole("button", { name: "Allow" }));
  expect(open).toHaveBeenCalledExactlyOnceWith(
    "https://example.org/report",
    "_blank",
    "noopener,noreferrer",
  );
  expect(frame.style.height).toBe("300px");
  const draft = sessionDraft(source, "s1");
  await receive("ui/message", { role: "user", content: [{ type: "text", text: "Try blue" }] }, 7);
  expect(draft.read().text).toBe("");
  act(() => {
    vi.advanceTimersByTime(500);
  });
  fireEvent.click(screen.getByRole("button", { name: "Allow" }));
  expect(draft.read().text).toBe("Try blue");
  Object.defineProperty(document, "fullscreenElement", {
    configurable: true,
    value: frame.parentElement,
  });
  act(() => {
    document.dispatchEvent(new Event("fullscreenchange"));
  });
  Reflect.deleteProperty(document, "fullscreenElement");
  await receive("tools/call", { name: "save", arguments: input }, 8);
  expect(screen.getByText(/Run save/).parentElement!.classList.contains("absolute")).toBe(true);
  await receive("tools/call", { name: "read" }, 12);
  expect(send).toHaveBeenCalledWith({ jsonrpc: "2.0", id: 12, result }, "*");
  await receive("ui/open-link", { url: "https://example.org/next" }, 13);
  expect(screen.queryByText("Open this link?")).toBeNull();
  expect(request).toHaveBeenCalledTimes(6);
  expect(screen.getByText(/Run save/)).toBeTruthy();
  act(() => {
    vi.advanceTimersByTime(500);
  });
  const replacement = "ed450361-135e-449b-a8a1-b068fc40cc5e";
  request.mockResolvedValueOnce({ ok: true, value: { confirm: replacement } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Allow" }));
  });
  expect(screen.getByText("https://example.org/next")).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Allow" }).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.getByText(/Run save/)).toBeTruthy();
  act(() => {
    vi.advanceTimersByTime(500);
  });
  fireEvent.click(screen.getByRole("button", { name: "Allow" }));
  await waitFor(() =>
    expect(request).toHaveBeenLastCalledWith({
      session: "s1",
      app,
      call: { name: "save", arguments: input, approval: replacement },
    }),
  );
});

test("slow fonts do not keep the app from starting", async ({ onTestFinished }) => {
  useFastClock();
  const { receive, send, frame } = await setup();
  const slow = deferred<Awaited<ReturnType<typeof fonts.facesOf>>>();
  const loadFont = vi.spyOn(fonts, "facesOf").mockReturnValueOnce(slow.promise);
  onTestFinished(() => {
    loadFont.mockRestore();
  });
  await receive("ui/initialize", initialize, 1);
  expect(send.mock.calls.at(-1)![0].result?.hostContext.styles.variables).toBeDefined();
  await receive("ui/notifications/initialized");
  act(() => {
    vi.advanceTimersByTime(10001);
  });
  expect(frame.isConnected).toBe(true);
  await act(async () =>
    slow.resolve([{ family: "Test", data: "data:font/woff2;base64,AAAA", range: "U+0041" }]),
  );
  expect(send.mock.calls.at(-1)![0]).toMatchObject({
    method: "ui/notifications/host-context-changed",
    params: { styles: { css: { fonts: expect.stringContaining("Test") } } },
  });
});

test("only a change to this app's full screen sends display details", async () => {
  const { receive, send, frame } = await setup();
  await receive("ui/initialize", initialize, 1);
  await receive("ui/notifications/initialized");
  send.mockClear();
  const change = async (value: Element | null) =>
    act(async () => {
      Object.defineProperty(document, "fullscreenElement", { configurable: true, value });
      document.dispatchEvent(new Event("fullscreenchange"));
    });
  try {
    await change(document.body);
    await change(null);
    expect.soft(send).not.toHaveBeenCalled();
    await change(frame.parentElement);
    expect(send.mock.calls.at(-1)![0].params).toEqual({
      displayMode: "fullscreen",
      containerDimensions: { maxHeight: window.innerHeight },
    });
    await change(null);
    expect(send.mock.calls.at(-1)![0].params).toEqual({
      displayMode: "inline",
      containerDimensions: { maxHeight: 640 },
    });
  } finally {
    Reflect.deleteProperty(document, "fullscreenElement");
  }
});

test("the app gets the host palette, radii and fonts even when the scheme stays light", async ({
  onTestFinished,
}) => {
  const { receive, send } = await setup();
  act(() => writeSavedSetting("theme", "light"));
  const computed = window.getComputedStyle;
  const mock = vi.spyOn(window, "getComputedStyle").mockImplementation((element) => {
    if (element === document.documentElement) {
      const style = document.createElement("div").style;
      style.setProperty("--radius-card", "14px");
      style.setProperty("--font-sans", '"Inter Variable", sans-serif');
      style.setProperty("--font-mono", "monospace");
      return style;
    }
    const style = computed(element);
    if (element instanceof HTMLElement && element.style.colorScheme)
      Object.defineProperty(style, "color", {
        get: () => {
          const token = element.style.color.slice(4, -1);
          return document.documentElement.style.getPropertyValue(token) || "white";
        },
      });
    return style;
  });
  onTestFinished(() => {
    mock.mockRestore();
  });
  await receive("ui/initialize", initialize, 1);
  await waitFor(() =>
    expect(send.mock.calls.at(-1)![0].result?.hostContext).toMatchObject({
      availableDisplayModes: ["inline", "fullscreen"],
      styles: {
        variables: {
          "--color-background-primary": "white",
          "--border-radius-md": "14px",
          "--font-sans": '"Inter Variable", sans-serif',
          "--font-mono": "monospace",
        },
      },
    }),
  );
  await receive("ui/notifications/initialized");
  await waitFor(() =>
    expect(send.mock.calls.at(-1)![0].params?.styles?.css?.fonts).toContain("@font-face"),
  );
  const css: string = send.mock.calls.at(-1)![0].params.styles.css.fonts;
  expect(css.match(/font-family:"Inter Variable"/g)).toHaveLength(2);
  expect(css.match(/src:url\(data:font\/woff2;base64,/g)).toHaveLength(2);
  expect(css.match(/unicode-range:U\+/g)).toHaveLength(2);
  act(() => writeSavedSetting("theme.light", "Paper"));
  expect(send.mock.calls.at(-1)![0]).toMatchObject({
    method: "ui/notifications/host-context-changed",
    params: {
      theme: "light",
      styles: { variables: { "--color-background-primary": expect.stringContaining("#fff9ed") } },
    },
  });
});

test("display requests report the actual mode and only enter from an active app", async () => {
  const { receive, send, frame } = await setup();
  const room = frame.parentElement!;
  const activation = { isActive: false };
  vi.stubGlobal("navigator", { userActivation: activation });
  const enter = vi.fn(async () => {
    Object.defineProperty(document, "fullscreenElement", { configurable: true, value: room });
    document.dispatchEvent(new Event("fullscreenchange"));
  });
  room.requestFullscreen = enter;
  const exit = vi.fn(async () => {
    Reflect.deleteProperty(document, "fullscreenElement");
    document.dispatchEvent(new Event("fullscreenchange"));
  });
  document.exitFullscreen = exit;
  const request = async (mode: string, result: string) => {
    send.mockClear();
    await receive("ui/request-display-mode", { mode }, 2);
    expect(send).toHaveBeenCalledWith({ jsonrpc: "2.0", id: 2, result: { mode: result } }, "*");
  };
  try {
    await receive("ui/initialize", initialize, 1);
    await receive("ui/notifications/initialized");
    activation.isActive = true;
    await request("fullscreen", "inline");
    frame.focus();
    activation.isActive = false;
    await request("fullscreen", "inline");
    expect(enter).not.toHaveBeenCalled();
    activation.isActive = true;
    enter.mockRejectedValueOnce(new Error("Denied"));
    await request("fullscreen", "inline");
    await request("fullscreen", "fullscreen");
    activation.isActive = false;
    await request("pip", "fullscreen");
    await request("inline", "inline");
    expect(exit).toHaveBeenCalledOnce();
    await receive("ui/request-display-mode", { mode: "other" }, 3);
    expect(send.mock.calls.at(-1)![0].error.code).toBe(-32600);
  } finally {
    Reflect.deleteProperty(document, "fullscreenElement");
    Reflect.deleteProperty(document, "exitFullscreen");
  }
});
