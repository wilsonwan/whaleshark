import { build } from "vite-plus";
import { expect, test } from "vite-plus/test";
import config from "../../vite.config";

test("the PDF reader ships only desktop-compatible scripts including the worker and both image decoders", async () => {
  const result = await build({
    configFile: false,
    root: "apps/web",
    logLevel: "silent",
    base: config.base,
    build: {
      ...config.build,
      write: false,
      rollupOptions: {
        ...config.build?.rollupOptions,
        input: "apps/web/src/files/pdf.ts",
        preserveEntrySignatures: "strict",
      },
    },
  });
  const output = [result].flat().flatMap((bundle) => ("output" in bundle ? bundle.output : []));
  const files = output.map((file) => file.fileName);
  const maps = output.find((file) => file.fileName.startsWith("assets/pdf-maps-"));
  expect.soft(maps?.type === "chunk" && maps.code.includes("90ms-RKSJ-H.bcmap")).toBe(true);
  expect.soft(files.filter((file) => !file.endsWith(".js"))).toEqual([]);
  expect.soft(files).toContainEqual(expect.stringMatching(/^assets\/pdf.worker.min-.*\.js$/));
  expect.soft(files).toContain("assets/jbig2_nowasm_fallback.js");
  expect.soft(files).toContain("assets/openjpeg_nowasm_fallback.js");
});
