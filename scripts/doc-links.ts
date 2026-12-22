import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { posix } from "node:path";

export interface Source {
  path: string;
  text: string;
}

interface Link {
  from: string;
  target: string;
}

const outside = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;
const withoutFences = (text: string) =>
  text.replace(/^ *(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ *\1[^\n]*$/gm, "");
const plainHeading = (heading: string) =>
  heading.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[`*]/g, "");

/** The anchors GitHub gives the headings of a Markdown page. */
export function anchors(text: string): Set<string> {
  const found = new Set<string>();
  for (const [, heading = ""] of withoutFences(text).matchAll(/^#{1,6} +(.+?)(?: +#+)?$/gm)) {
    const slug = plainHeading(heading)
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\p{M}\p{Pc}\- ]/gu, "")
      .replaceAll(" ", "-");
    let anchor = slug;
    for (let number = 1; found.has(anchor); number++) anchor = `${slug}-${number}`;
    found.add(anchor);
  }
  return found;
}

function pageLinks({ path, text }: Source): Link[] {
  const prose = withoutFences(text).replace(/`[^`\n]*`/g, "");
  return [...prose.matchAll(/\]\(<?([^)\s>]+)>?(?: "[^"]*")?\)|^\[[^\]]+\]: +(\S+)/gm)]
    .map((match) => match[1] ?? match[2] ?? "")
    .filter((target) => target && !outside.test(target))
    .map((target) => ({
      from: path,
      target: target.startsWith("#")
        ? path + target
        : posix.normalize(posix.join(posix.dirname(path), target)),
    }));
}

function appLinks({ path, text }: Source): Link[] {
  return [...text.matchAll(/["'`/](docs\/[\w./-]+\.md(?:#[\w-]+)?)["'`]/g)].map((match) => ({
    from: path,
    target: match[1] ?? "",
  }));
}

/**
 * Every link between the pages, or from an app to the guide, whose page or heading does not
 * exist. `files` is every path in the repository.
 */
export function brokenLinks(
  pages: readonly Source[],
  apps: readonly Source[],
  files: readonly string[],
): string[] {
  const known = new Set(files.flatMap((file) => [file, ...parents(file)]));
  const headings = new Map(pages.map(({ path, text }) => [path, anchors(text)]));
  return [...pages.flatMap(pageLinks), ...apps.flatMap(appLinks)].flatMap(({ from, target }) => {
    const [file = "", anchor] = target.replace(/\/(?=#|$)/, "").split("#");
    if (!known.has(file)) return [`${from} links to ${target}, but ${file} does not exist.`];
    if (anchor && !headings.get(file)?.has(anchor))
      return [`${from} links to ${target}, but ${file} has no such heading.`];
    return [];
  });
}

function parents(file: string): string[] {
  const parts = file.split("/");
  return parts.slice(1).map((_, index) => parts.slice(0, index + 1).join("/"));
}

/** The broken links of the checkout that the process runs in, new files included. */
export function brokenRepositoryLinks(): string[] {
  const files = execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    { encoding: "utf8" },
  )
    .split("\0")
    .filter((file) => file && existsSync(file));
  const read = (path: string): Source => ({ path, text: readFileSync(path, "utf8") });
  const apps = files.filter((file) => /^apps\/(?:android|web)\/.*\/guide\.(?:kt|tsx)$/i.test(file));
  if (apps.length !== 2)
    throw new Error("Expected one guide file in the web app and one on Android.");
  return brokenLinks(files.filter((file) => file.endsWith(".md")).map(read), apps.map(read), files);
}
