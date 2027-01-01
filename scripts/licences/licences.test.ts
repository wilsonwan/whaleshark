import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { normalizePath } from "vite-plus";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import type { Licence } from "../../apps/web/src/licences/list.ts";
import { modelList } from "../../apps/server/src/dictation/models.ts";
import { findPackage } from "../installed-package.ts";
import { grammarsEntry } from "./desktop.ts";
import { downloadEntries } from "./downloads.ts";
import { finishEntries } from "./entries.ts";
import { checkNoticesUsed, packageEntry, repositoryAddress } from "./npm.ts";
import { checkEngineParts } from "./server.ts";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ws-licences-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function put(name: string, manifest: object, files: Record<string, string> = {}) {
  const folder = join(root, name);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "package.json"), JSON.stringify({ name, ...manifest }));
  for (const [file, text] of Object.entries(files)) writeFileSync(join(folder, file), text);
  return folder;
}

const entry = (name: string, more: Partial<Licence> = {}): Licence => ({
  name,
  version: "1.0.0",
  licence: "MIT",
  places: ["Desktop"],
  text: "text",
  ...more,
});

test("a package that ships without a licence name or text fails, and each one is named", () => {
  const bare = packageEntry(put("bare", { version: "1.0.0", license: "MIT" }), ["Desktop"]);
  const unnamed = packageEntry(
    put("unnamed", { version: "2.0.0", license: "SEE LICENSE IN LICENSE" }, { LICENSE: "text" }),
    ["Desktop"],
  );
  expect(() => finishEntries([bare, unnamed])).toThrow(
    "bare 1.0.0 has no licence text\nunnamed 2.0.0 has no licence name",
  );
});

test("the server licence list includes ssh2 under MIT with its own licence text", () => {
  const folder = findPackage(join(import.meta.dirname, "../../apps/server"), "ssh2");
  const [ssh] = finishEntries([packageEntry(folder, ["Server"])]);
  expect(ssh).toMatchObject({ name: "ssh2", licence: "MIT" });
});

test("a notice written by hand fails once its package changes, has a licence of its own or no longer ships", () => {
  const notices = { odd: { version: "1.0.0", text: "xterm.txt" } };
  const listed = packageEntry(put("odd", { version: "1.0.0", license: "MIT" }), [], notices);
  expect(listed.text).toContain("The xterm.js authors");
  expect(() => checkNoticesUsed([listed], notices)).not.toThrow();
  expect(() => checkNoticesUsed([entry("other")], notices)).toThrow("odd");
  expect(() => packageEntry(put("odd", { version: "1.1.0" }), [], notices)).toThrow(
    "is for 1.0.0, not 1.1.0",
  );
  const own = put("odd", { version: "1.0.0" }, { LICENSE: "text" });
  expect(() => packageEntry(own, [], notices)).toThrow("not needed");
});

test("the PDF reader includes the character map and image decoder notices", () => {
  const { text } = packageEntry("apps/web/node_modules/pdfjs-dist", []);
  expect(text).toContain("Adobe Systems Incorporated");
  expect(text).toContain("The PDFium Authors");
  expect(text).toContain("Universite catholique de Louvain");
});

test("matching the start of a grammar version range does not replace a licence review", () => {
  const langs = put("node_modules/@shikijs/langs", {
    version: "5.0.0",
    devDependencies: { "tm-grammars": "^2.0.0" },
  });
  put("apps/web/node_modules/tm-grammars", { version: "2.0.0" });
  const file = normalizePath(join(langs, "dist/example.mjs"));
  expect(() => grammarsEntry(root, [file])).toThrow(
    "Review the notices of tm-grammars 2.0.0 for @shikijs/langs 5.0.0",
  );
});

test("entries are joined by name and version, and sorted without regard to case", () => {
  const entries = finishEntries([
    entry("zod"),
    entry("Beta"),
    entry("alpha"),
    entry("zod", { places: ["Server"] }),
  ]);
  expect(entries.map(({ name }) => name)).toEqual(["alpha", "Beta", "zod"]);
  expect(entries.at(-1)?.places).toEqual(["Desktop", "Server"]);
});

test("a model without an author to credit, or one that is credited and not offered, fails", () => {
  const [first, ...others] = modelList.models;
  const unknown = { ...modelList, models: [{ ...first!, id: "new" }, ...others] };
  expect(() => downloadEntries(unknown)).toThrow("new has no author");
  expect(() => downloadEntries({ ...modelList, models: others })).toThrow(first!.id);
});

test("a licence that the speech engine gains fails", () => {
  for (const name of [
    "LICENSE",
    "LICENSE.ggml",
    "LICENSE.miniz",
    "LICENSE.silero_vad",
    "LICENSE.new",
  ])
    writeFileSync(join(root, name), "text");
  expect(() => checkEngineParts(root, "text")).toThrow("LICENSE.new");
});

test.each([
  ["wooorm/ccount", "https://github.com/wooorm/ccount"],
  ["git+https://github.com/honojs/hono.git", "https://github.com/honojs/hono"],
  ["git+ssh://git@github.com/a/b.git", "https://github.com/a/b"],
  ["file:../x", undefined],
])("the repository %s is at %s", (repository, address) => {
  expect(repositoryAddress({ url: repository })).toBe(address);
});

test("the Whisper Small download credits its author and the GGUF conversion", () => {
  const entry = downloadEntries().find(({ name }) => name === "Whisper Small");
  expect(entry).toMatchObject({
    licence: "Apache-2.0",
    source: "https://huggingface.co/openai/whisper-small",
    terms: "https://www.apache.org/licenses/LICENSE-2.0",
  });
  expect(entry?.text).toContain("by OpenAI");
  expect(entry?.text).toContain("handy-computer/whisper-small-gguf");
});
