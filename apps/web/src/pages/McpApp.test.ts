import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, test, vi } from "vite-plus/test";

test("size changes share one update and excess requests get an error", () => {
  const html = readFileSync(new URL("../../public/mcp-app.html", import.meta.url), "utf8");
  const parent = { postMessage: vi.fn() };
  const child = { postMessage: vi.fn() };
  const listen = vi.fn();
  const timer = vi.fn();
  runInNewContext(html.split("<script>")[1]!.split("</script>")[0]!, {
    parent,
    performance: { now: () => 0 },
    TextEncoder,
    addEventListener: listen,
    setTimeout: timer,
    document: { createElement: () => ({ contentWindow: child }), body: { append: () => {} } },
  });
  const receive = listen.mock.calls[0]![1];
  receive({
    source: parent,
    data: { method: "ui/notifications/sandbox-resource-ready", params: { html: "" } },
  });
  parent.postMessage.mockClear();
  for (let height = 1; height <= 40; height++)
    receive({
      source: child,
      data: { jsonrpc: "2.0", method: "ui/notifications/size-changed", params: { height } },
    });
  receive({
    source: child,
    data: { jsonrpc: "2.0", method: "ui/notifications/size-changed", params: { width: 320 } },
  });
  for (let id = 1; id <= 31; id++)
    receive({
      source: child,
      data: { jsonrpc: "2.0", method: "tools/call", params: { name: "read" }, id },
    });
  expect(parent.postMessage).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }), "*");
  expect(child.postMessage).toHaveBeenCalledWith(
    expect.objectContaining({ id: 31, error: expect.anything() }),
    "*",
  );
  expect(timer).toHaveBeenCalledTimes(1);
  timer.mock.calls[0]![0]();
  expect(parent.postMessage).toHaveBeenCalledTimes(31);
  expect(parent.postMessage).toHaveBeenLastCalledWith(
    expect.objectContaining({ params: { height: 40, width: 320 } }),
    "*",
  );
});
