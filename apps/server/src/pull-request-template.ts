import { prefix } from "./session-title.ts";
import type { ForgeLocation } from "./forge.ts";

const maxCharacters = 8000;
const maxBytes = 4 * maxCharacters;
const maxListing = 256 * 1024;
const folders = [".github/", "", "docs/"];
const endings = [".md", ".txt", ""];

const isFile = (mode: string) => mode === "100644" || mode === "100755";

/** The ID of the first file that is a template, in the order of `folders` and `endings`. */
async function find({ run, repository }: ForgeLocation, commit: string) {
  for (const folder of folders) {
    const output = await run({
      cwd: repository.root,
      args: ["ls-tree", "-z", commit, ...(folder ? ["--", folder] : [])],
      maxStdout: maxListing,
      overflow: "cut",
      localOnly: true,
    });
    if (output.code !== 0 && !output.cut) return;
    const found = new Map<string, string>();
    for (const line of output.stdout.toString().split("\0")) {
      const entry = /^(\d+) blob ([a-f0-9]+)\t(.+)$/su.exec(line);
      if (!entry || !isFile(entry[1])) continue;
      const name = entry[3].slice(folder.length).toLowerCase();
      if (!found.has(name)) found.set(name, entry[2]);
    }
    for (const ending of endings) {
      const id = found.get("pull_request_template" + ending);
      if (id) return id;
    }
  }
}

/** The pull request template of the repository at `commit`, or nothing when none can be used. */
export async function pullRequestTemplate(
  location: ForgeLocation,
  commit: string,
): Promise<string | undefined> {
  try {
    const id = await find(location, commit);
    if (!id) return;
    const { code, cut, stdout } = await location.run({
      cwd: location.repository.root,
      args: ["cat-file", "blob", id],
      maxStdout: maxBytes,
      overflow: "cut",
      localOnly: true,
    });
    if (code !== 0 || cut) return;
    const text = new TextDecoder("utf-8", { fatal: true }).decode(stdout);
    return text.trim() && prefix(text, maxCharacters) === text ? text : undefined;
  } catch {
    return;
  }
}
