import { test, expect } from "vite-plus/test";
import { appVersionLabel } from "./app-version";

test("only build metadata marks the displayed app version as a development build", () => {
  expect(appVersionLabel("0.0.1")).toBe("0.0.1");
  expect(appVersionLabel("0.0.1-nightly.20261222.1")).toBe("0.0.1-nightly.20261222.1");
  expect(appVersionLabel("0.0.1+abc")).toBe("0.0.1+abc (development build)");
});
