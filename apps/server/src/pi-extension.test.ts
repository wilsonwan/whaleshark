import { expect, test, vi } from "vite-plus/test";
import register from "./pi-extension.ts";

const answer = vi.hoisted(() => vi.fn());
vi.mock("node:fs", () => ({
  fstatSync: () => ({ isSocket: () => true }),
  readSync: (_fd: number, buffer: Buffer, offset: number) =>
    offset
      ? 0
      : buffer.write(
          JSON.stringify({ url: "http://127.0.0.1:1234/mcp", token: "a".repeat(43), only: [] }),
        ),
  writeSync: answer,
  closeSync: vi.fn(),
}));

test("Pi accepts an empty grant without registering the reading server", async () => {
  const registerMcpServer = vi.fn();
  register({ getActiveTools: () => [], on: vi.fn(), registerMcpServer });
  await vi.waitFor(() => expect(answer).toHaveBeenCalledWith(3, "1"));
  expect(registerMcpServer).not.toHaveBeenCalled();
});
