import { writeFileSync, truncateSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import { temporaryFolder } from "./ssh/test-support";
import { namesInLog, logLimit } from "./page-log";

test("only resolver and DNS events count, and a full or incomplete capture fails", async () => {
  const { path, remove } = await temporaryFolder();
  try {
    const file = join(path, "log");
    const constants = { logEventTypes: { DNS_QUERY: 1, HOST_RESOLVER_REQUEST: 2, URL_REQUEST: 3 } };
    const events = [
      { type: 1, name: "a.test" },
      { type: 2, name: "b.test" },
      { type: 3, name: "c.test" },
    ];
    const json = JSON.stringify({ constants, events });
    writeFileSync(file, json);
    expect(namesInLog(file)).toContain("a.test");
    expect(namesInLog(file)).toContain("b.test");
    expect(namesInLog(file)).not.toContain("c.test");
    writeFileSync(file, json.slice(0, -1));
    expect(() => namesInLog(file)).toThrow();
    writeFileSync(file, JSON.stringify({ constants, events: [] }));
    expect(() => namesInLog(file)).toThrow();
    expect(logLimit).toBe(16 * 1024 * 1024);
    truncateSync(file, logLimit);
    expect(() => namesInLog(file)).toThrow(/small regular file/);
    truncateSync(file, logLimit + 1);
    expect(() => namesInLog(file)).toThrow(/small regular file/);
  } finally {
    await remove();
  }
});
