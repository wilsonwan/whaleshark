import { realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import { errorCode, isGitPath } from "@whaleshark/protocol";
import { excludingData } from "./files-call.ts";
import type { ForgeLocation } from "./forge.ts";
import { diffCommand, patchOptions, summaryOptions, untrackedFile } from "./git.ts";
import { parseSummary } from "./git-diff.ts";
import { checkExit, decodeLine, outputLines } from "./git-target.ts";
import { refCommit } from "./git-write.ts";
import { MethodError } from "./method-error.ts";
import { maxProposalFiles, maxProposalCommits, type Comparison } from "./pull-request-input.ts";

const maxOutput = 2 * 1024 * 1024;

function patchText(output: Buffer, cut: boolean) {
  try {
    const patch = new TextDecoder("utf-8", { fatal: true }).decode(output, { stream: cut });
    return { patch };
  } catch {
    return { omitted: "not UTF-8" };
  }
}

export async function compareBranch(
  location: ForgeLocation,
  remote: string,
  base: string,
  includeChanges: boolean,
  dataPath?: string,
) {
  const cwd = location.repository.root;
  const comparison: Comparison = { commits: [], files: [], total: 0, more: false, cut: false };
  async function git(args: readonly string[], allowOne = false) {
    const output = await location.run({
      cwd,
      args,
      maxStdout: maxOutput,
      overflow: "cut",
      localOnly: true,
    });
    checkExit(output, location, allowOne);
    if (output.cut) comparison.cut = true;
    return output;
  }
  const head = await refCommit(location, "HEAD");
  const target = head && (await refCommit(location, "refs/remotes/" + remote + "/" + base));
  let start = head;
  if (head && target) {
    const log = await git([
      "log",
      "--no-show-signature",
      "--no-notes",
      "--max-count=" + (maxProposalCommits + 1),
      "-z",
      "--format=%s%x00%b",
      target + ".." + head,
      "--",
    ]);
    const fields = log.stdout.toString().split("\0", 2 * (maxProposalCommits + 1));
    for (let i = 0; i < fields.length; i += 2) {
      if (i === fields.length - 1 && !fields[i]) break;
      comparison.commits.push({
        subject: fields[i],
        body: (fields[i + 1] ?? "").replace(/\n$/, ""),
      });
    }
    const merge = await git(["merge-base", target, head], true);
    if (merge.code === 0) {
      const [id] = outputLines(merge.stdout, 1);
      if (!id || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(id))
        throw new MethodError(errorCode.gitFailed, "Git gave no usable merge base.");
      start = id;
    }
  }
  if (!includeChanges && (!head || start === head)) return comparison;
  const staged =
    includeChanges &&
    (await git([...diffCommand, "--cached", "--quiet", ...summaryOptions], true)).code === 1;
  const command = [
    ...diffCommand,
    ...(staged ? ["--cached"] : []),
    ...(start ? [start] : []),
    ...(!includeChanges && head ? [head] : []),
  ];
  if (head || staged) {
    const output = await git(
      excludingData(
        [...command, ...summaryOptions, "--no-renames", "--raw", "--numstat", "-z"],
        dataPath,
      ),
    );
    comparison.more = output.cut;
    const fields = output.stdout.toString("latin1").split("\0");
    let index = 0;
    while (fields[index]?.startsWith(":") && index + 2 < fields.length) {
      comparison.total++;
      index += 2;
    }
    for (let i = 0; i < Math.min(maxProposalFiles, comparison.total); i++) {
      const letter = fields[2 * i].slice(-1);
      const bytes = Buffer.from(fields[2 * i + 1], "latin1");
      const path = decodeLine(bytes);
      const stat = fields[index + i];
      const counts =
        stat && index + i + 1 < fields.length
          ? parseSummary(Buffer.from(stat, "latin1")).counts
          : undefined;
      comparison.files.push({
        path: path ?? bytes.toString(),
        change: letter,
        async read(wantPatch) {
          if (counts === null) return { omitted: "binary" };
          if (!path || !isGitPath(path)) return { counts, omitted: "unavailable" };
          if (!wantPatch) return { counts };
          const args = [...command, ...patchOptions, "--no-renames"];
          const patch = await git(excludingData(args, dataPath, "", path));
          return { counts, ...patchText(patch.stdout, patch.cut) };
        },
      });
    }
  }
  if (includeChanges && !staged) {
    const untracked = await git(
      excludingData(["ls-files", "--others", "--exclude-standard", "-z"], dataPath),
    );
    if (untracked.cut) comparison.more = true;
    const { stdout } = untracked;
    for (let from = 0; from < stdout.length;) {
      const end = stdout.indexOf(0, from);
      if (end < 0) break;
      const bytes = stdout.subarray(from, end);
      from = end + 1;
      comparison.total++;
      if (comparison.total > maxProposalFiles) continue;
      const path = decodeLine(bytes);
      comparison.files.push({
        path: path ?? bytes.toString(),
        change: "A",
        async read(wantPatch) {
          if (!path || !isGitPath(path)) return { omitted: "unavailable" };
          const absolute = join(cwd, path);
          const parent = dirname(absolute);
          if ((await realpath(parent)) !== parent) return { omitted: "unavailable" };
          const file = await untrackedFile(absolute);
          if (file.kind === "too-large") return { omitted: "too large" };
          if (file.kind === "link")
            return {
              counts: { added: 1, removed: 0 },
              ...(file.text === undefined
                ? { omitted: "not UTF-8" }
                : { patch: "+++ " + path + "\n+" + file.text }),
            };
          const output = await git(
            [
              ...diffCommand,
              "--no-index",
              ...(wantPatch ? patchOptions : summaryOptions),
              "--numstat",
              "-z",
              "--",
              "/dev/null",
              "./" + path,
            ],
            true,
          );
          const boundary = output.stdout.indexOf("\0\0");
          const counts = parseSummary(
            output.stdout.subarray(0, boundary < 0 ? undefined : boundary),
          ).counts;
          if (counts === null) return { omitted: "binary" };
          return {
            counts,
            ...(boundary < 0 ? {} : patchText(output.stdout.subarray(boundary + 2), output.cut)),
          };
        },
      });
    }
  }
  return comparison;
}
