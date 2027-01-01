import { expect, test } from "vite-plus/test";
import { acpRegistryEntry, customAcpMethods, acpRegistryInfo } from "./custom-acp.ts";

const { params } = customAcpMethods["agents.acp"];
const request = {
  action: "download",
  key: "orchid",
  version: "1.0.0",
  update: "acpone",
  requestId: "attempt-one",
};
test("a download identifies a release and never supplies a program or location", () => {
  expect(params.parse(request)).toEqual(request);
  for (const extra of [
    { url: "https://example.org" },
    { command: "path" },
    { args: [] },
    { requestId: "" },
  ])
    expect(params.safeParse({ ...request, ...extra }).success).toBe(false);
  expect(params.parse({ action: "cancelDownload", requestId: "attempt-one" })).toEqual({
    action: "cancelDownload",
    requestId: "attempt-one",
  });
});
test("registry metadata is optional and checks transfer details and links", () => {
  const original = {
    key: "orchid",
    name: "Orchid",
    version: "1.0.0",
    description: "",
    command: "orchid",
    args: [],
    missing: false,
  };
  expect(acpRegistryEntry.parse(original)).toEqual(original);
  const row = {
    ...original,
    docs: "https://example.org/docs",
    source: "https://example.org/src",
    download: { bytes: 121, sha256: "a".repeat(64) },
  };
  expect(acpRegistryEntry.parse(row)).toEqual(row);
  for (const extra of [
    { download: { bytes: -1 } },
    { download: { sha256: "bad" } },
    { docs: "file:///tmp" },
  ])
    expect(acpRegistryEntry.safeParse({ ...row, ...extra }).success).toBe(false);
  expect(acpRegistryInfo.parse({ ...original, overridden: false })).toEqual({
    key: "orchid",
    version: "1.0.0",
    overridden: false,
  });
});
test("a program replacement preserves literal arguments and null restores the registry", () => {
  for (const program of [null, { command: "/bin/agent", args: ['"quotes"', "two words", ""] }]) {
    const change = { action: "setProgram", id: "acpone", program };
    expect(params.parse(change)).toEqual(change);
  }
  expect(
    params.safeParse({
      action: "setProgram",
      id: "acpone",
      program: { command: "agent", args: Array(65).fill("a") },
    }).success,
  ).toBe(false);
});
