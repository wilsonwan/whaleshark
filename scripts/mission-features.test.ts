import { globSync, readFileSync } from "node:fs";
import { expect, test } from "vite-plus/test";
import * as protocol from "../packages/protocol/src/index.ts";

const { missionsFeature, serverFeatures, supportedFeatures } = protocol;

const sources = globSync("apps/{web,desktop}/src/**/*.{ts,tsx}")
  .map((file) => file.replaceAll("\\", "/"))
  .filter((file) => !/\.test\.tsx?$|\/test\//.test(file))
  .sort()
  .map((file) => ({ file, text: readFileSync(file, "utf8") }));

function filesThatAskFor(feature: string): string[] {
  const constants = Object.entries(protocol)
    .filter(([, value]) => value === feature)
    .map(([name]) => `\\b${name}\\b`);
  const asked = new RegExp([...constants, `(["'\`])${feature}\\1`].join("|"));
  return sources.filter(({ text }) => asked.test(text)).map(({ file }) => file);
}

test("the desktop app announces every feature of projects that it asks for", () => {
  const askedFor = serverFeatures
    .filter((feature) => feature.startsWith("mission"))
    .map((feature) => ({ feature, files: filesThatAskFor(feature) }))
    .filter(({ files }) => files.length > 0);
  expect(askedFor.map(({ feature }) => feature)).toContain(missionsFeature);
  const missing = askedFor
    .filter(({ feature }) => !supportedFeatures.includes(feature))
    .map(({ feature, files }) => `${feature}, which ${files.join(" and ")} asks for`);
  expect(
    missing,
    "Add these names to supportedFeatures in packages/protocol/src/version.ts and to the list in client.test.ts.",
  ).toEqual([]);
});
