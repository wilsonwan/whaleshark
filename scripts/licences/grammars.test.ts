import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "vite-plus/test";
import webApp from "../../apps/web/vite.config.ts";
import { withheldLanguages } from "../../apps/web/src/markdown/withheld.ts";
import { grammarNotices } from "./grammars.ts";
import { withoutGrammars } from "./withheld-grammars.ts";

const section = (files: string, spdx: string, text: string) =>
  `Files:   ${files}\nLicense: https://example.com\nSPDX:    ${spdx}\n-----\n${text}\n`;
const notice = (...sections: string[]) =>
  ["The notices", ...sections].join(`\n${"=".repeat(105)}\n`);

test("only the notices of the grammars that ship are kept, and the grammars without one are named", () => {
  const { text, missing } = grammarNotices(
    notice(section("a.json, b.json", "MIT", "First text"), section("c.json", "GPL-3.0", "Third")),
    ["b", "d"],
  );
  expect(text).toContain("First text");
  expect(text).not.toContain("Third");
  expect(missing).toEqual(["d"]);
});

test.each([
  ["GPL-3.0", ""],
  ["LGPL-3.0", ""],
  ["AGPL-3.0", ""],
  ["GNU", ""],
  ["NOASSERTION", "             GNU AFFERO GENERAL PUBLIC LICENSE\n  Version 3"],
  ["NOASSERTION", "You can redistribute it and/or modify\nit under the terms of the GNU Lesser"],
])("a grammar that ships under %s fails: %s", (spdx, text) => {
  expect(() => grammarNotices(notice(section("a.json, b.json", spdx, text)), ["b"])).toThrow(
    "copyleft licence: b",
  );
});

test("the withheld grammars are the ones tm-grammars names a copyleft licence for", () => {
  const real = readFileSync(
    fileURLToPath(new URL("../../apps/web/node_modules/tm-grammars/NOTICE", import.meta.url)),
    "utf8",
  );
  const all = [...real.matchAll(/^Files?:\s+(.+)$/gm)].flatMap(([, names = ""]) =>
    names.split(",").map((name) => name.trim().replace(/\.json$/, "")),
  );
  expect(() => grammarNotices(real, all)).toThrow(`licence: ${withheldLanguages.join(", ")}`);
  const others = all.filter((name) => !(withheldLanguages as readonly string[]).includes(name));
  expect(() => grammarNotices(real, others)).not.toThrow();
});

test("a withheld grammar loses its import, and one that Shiki's list imports in another way fails", () => {
  const list = `[() => import("@shikijs/langs/a"), () => import("@shikijs/langs/ab")]`;
  expect(withoutGrammars(list, ["a"])).toBe(
    `[() => Promise.resolve({ default: [] }), () => import("@shikijs/langs/ab")]`,
  );
  expect(() => withoutGrammars(list, ["c"])).toThrow("c");
});

test("the highlighter's worker, a build of its own, leaves the withheld grammars out too", () => {
  const plugins = webApp.worker?.plugins?.().flat() ?? [];
  expect(plugins).toContainEqual(expect.objectContaining({ name: "withheld-grammars" }));
});
