import { loadConfigFromFile } from "vite-plus";
import { expect, test, vi } from "vite-plus/test";
import { nightlyVariable } from "./release-version.ts";

test.each([undefined, "", "1.2.3-nightly.20261222.1"])(
  "the browser bundle receives the nightly build version %s",
  async (version) => {
    vi.stubEnv(nightlyVariable, version);
    try {
      const loaded = await loadConfigFromFile(
        { command: "build", mode: "production" },
        "apps/web/vite.config.ts",
        undefined,
        undefined,
        undefined,
        "native",
      );
      expect(loaded?.config.define?.["import.meta.env.VITE_NIGHTLY_VERSION"]).toBe(
        JSON.stringify(version ?? ""),
      );
    } finally {
      vi.unstubAllEnvs();
    }
  },
);
