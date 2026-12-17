import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export interface V8Range {
  readonly startOffset: number;
  readonly endOffset: number;
  readonly count: number;
}

export interface V8Script {
  readonly url: string;
  readonly functions: readonly { readonly ranges: readonly V8Range[] }[];
}

interface IstanbulPosition {
  readonly line: number;
  readonly column: number;
}

export interface IstanbulFile {
  readonly path: string;
  readonly statementMap: Readonly<Record<string, { readonly start: IstanbulPosition }>>;
  readonly s: Readonly<Record<string, number>>;
}

/** The offset of the first character of each line that is not blank, or -1 for a blank line. */
export function lineOffsets(text: string): number[] {
  const offsets: number[] = [];
  let start = 0;
  for (const line of text.split("\n")) {
    const indent = line.search(/\S/);
    offsets.push(indent === -1 ? -1 : start + indent);
    start += line.length + 1;
  }
  return offsets;
}

/**
 * For each offset, whether the innermost V8 range around it ran. V8's ranges nest, and a later
 * range of the same span overrides an earlier one. An offset outside every range did not run.
 */
export function ranAt(offsets: readonly number[], ranges: readonly V8Range[]): boolean[] {
  const sorted = ranges
    .map((range, order) => ({ range, order }))
    .sort(
      (a, b) =>
        a.range.startOffset - b.range.startOffset ||
        b.range.endOffset - a.range.endOffset ||
        a.order - b.order,
    );
  const order = offsets
    .map((offset, index) => ({ offset, index }))
    .sort((a, b) => a.offset - b.offset);
  const ran = offsets.map(() => false);
  const open: V8Range[] = [];
  let next = 0;
  for (const { offset, index } of order) {
    if (offset < 0) continue;
    while (next < sorted.length && sorted[next]!.range.startOffset <= offset) {
      open.push(sorted[next]!.range);
      next++;
    }
    while (open.length > 0 && open.at(-1)!.endOffset <= offset) open.pop();
    const innermost = [...open].reverse().find((range) => range.endOffset > offset);
    ran[index] = (innermost?.count ?? 0) > 0;
  }
  return ran;
}

/**
 * Line coverage gathered from the V8 coverage files of processes the tests started. Node runs this
 * repository's TypeScript by blanking its types, so V8's offsets are offsets in the source files.
 */
export class ChildCoverage {
  readonly #lines = new Map<string, { offsets: number[]; ran: boolean[]; left: number }>();
  readonly #prefix: string;

  constructor(root: string) {
    this.#prefix = root.endsWith("/") ? root : `${root}/`;
  }

  add(scripts: readonly V8Script[]): void {
    for (const script of scripts) {
      if (!script.url.startsWith("file://")) continue;
      const path = fileURLToPath(script.url);
      if (!path.startsWith(this.#prefix) || path.includes("/node_modules/")) continue;
      const file = this.#file(path);
      if (!file || file.left === 0) continue;
      const ran = ranAt(
        file.offsets,
        script.functions.flatMap((fn) => fn.ranges),
      );
      ran.forEach((yes, index) => {
        if (yes && !file.ran[index]) {
          file.ran[index] = true;
          file.left--;
        }
      });
    }
  }

  /** Whether a 1-based line ran in any started process. */
  ran(path: string, line: number): boolean {
    return this.#lines.get(path)?.ran[line - 1] ?? false;
  }

  #file(path: string) {
    let file = this.#lines.get(path);
    if (!file && path.endsWith(".ts") && existsSync(path)) {
      const offsets = lineOffsets(readFileSync(path, "utf8"));
      file = { offsets, ran: offsets.map(() => false), left: offsets.filter((o) => o >= 0).length };
      this.#lines.set(path, file);
    }
    return file;
  }
}

/**
 * Line coverage in percent per file: a line counts when a statement starts on it, and is covered
 * when the test runner saw one of those statements run or a started process ran the line.
 */
export function lineCoverage(
  files: readonly IstanbulFile[],
  child: ChildCoverage,
): Map<string, number> {
  const coverage = new Map<string, number>();
  for (const file of files) {
    const lines = new Map<number, boolean>();
    for (const [id, statement] of Object.entries(file.statementMap)) {
      const line = statement.start.line;
      lines.set(
        line,
        lines.get(line) === true || (file.s[id] ?? 0) > 0 || child.ran(file.path, line),
      );
    }
    const covered = [...lines.values()].filter(Boolean).length;
    coverage.set(file.path, lines.size === 0 ? 100 : (100 * covered) / lines.size);
  }
  return coverage;
}
