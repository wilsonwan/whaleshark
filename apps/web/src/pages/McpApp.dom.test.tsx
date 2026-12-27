import { deferred } from "../test/agents";
import { useFastClock } from "../test/fast-clock";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { createMockSource, renderApp } from "../test/app";
import { openSession } from "../test/git";
import { sessionDraft } from "../composer";
import { project, session } from "../test/sessions";
import { writeSavedSetting } from "../saved-settings";
import type { Params } from "@whaleshark/protocol";

async function load(gone = false) {
  let show = () => {};
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: (items: { isIntersecting: boolean }[]) => void) {
        show = () => callback([{ isIntersecting: true }]);
      }
      observe() {}
      disconnect() {}
      unobserve() {}
    },
  );
  const app = "aab164ff-c062-4f74-9def-947abd645e13";
  const input = { id: 1 };
  const result = { content: [{ type: "text", text: "Blue" }] };
  const request = vi.fn(async ({ call }: Params<"mcp.app">) => ({
    ok: true as const,
    value: gone
      ? { gone: true as const }
      : call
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
  const source = createMockSource({
    projects: [project("p1")],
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
  return { request, source, input, result, app };
}
async function setup() {
  const { request, source, input, result, app } = await load();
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
  return { receive, request, source, send, frame, input, result, app };
}
test("a view that expired is distinct from a server that is away", async () => {
  await load(true);
  expect(await screen.findByText("This app can no longer be shown.")).toBeTruthy();
});
test("a view that never initializes gives way to the unavailable line", async () => {
  useFastClock();
  const { receive, frame } = await setup();
  await receive("ui/initialize", {}, 1);
  act(() => {
    vi.advanceTimersByTime(10001);
  });
  expect(frame.isConnected).toBe(false);
  expect(screen.getByText("The MCP server is away.")).toBeTruthy();
});
test("an app below a completed step loads in view, follows the theme and asks before a write", async () => {
  useFastClock();
  const { receive, request, source, send, frame, input, result, app } = await setup();
  await receive(
    "ui/initialize",
    {
      protocolVersion: "2026-01-26",
      appInfo: { name: "Notes", version: "1" },
      appCapabilities: {},
    },
    1,
  );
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
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({
      method: "ui/notifications/host-context-changed",
      params: expect.objectContaining({ theme: "dark" }),
    }),
    "*",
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
