import { realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import { errorCode, isGitPath } from "@whaleshark/protocol";
import { excludingData } from "./files-call.ts";
import type { ForgeLocation } from "./forge.ts";
import { diffCommand, patchOptions, summaryOptions, untrackedFile } from "./git.ts";
import { parseSummary } from "./git-diff.ts";
import { checkExit, decodeLine, outputLines } from "./git-target.ts";
import { refCommit } from "./git-write.ts";
import { likelySecrets, secretOmission } from "./likely-secrets.ts";
import { hasSecretName, patchHoldsKey } from "./secret-files.ts";
import { MethodError } from "./method-error.ts";
import { maxProposalFiles, maxProposalCommits, type Comparison } from "./pull-request-input.ts";

const maxStyleCommits = 10;
const maxOutput = 2 * 1024 * 1024;

function patchText(output: Buffer, cut: boolean) {
  try {
    const patch = new TextDecoder("utf-8", { fatal: true }).decode(output, { stream: cut });
    return patchHoldsKey(patch) ? { omitted: secretOmission } : { patch };
  } catch {
    return { omitted: "not UTF-8" };
  }
}

function newComparison(location: ForgeLocation) {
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
  const isStaged = async () =>
    (await git([...diffCommand, "--cached", "--quiet", ...summaryOptions], true)).code === 1;
  return { comparison, git, isStaged };
}

type Work = ReturnType<typeof newComparison>;

/** What the working folder, or its index with `staged`, has that the last commit has not. */
export async function compareChanges(
  location: ForgeLocation,
  options: { staged: boolean; paths?: readonly string[]; dataPath?: string },
) {
  const { dataPath, paths } = options;
  const staged = options.staged && !paths;
  const only = paths && new Set(paths);
  const work = newComparison(location);
  const head = await refCommit(location, "HEAD");
  if (head) {
    const log = await work.git([
      "log",
      "--no-show-signature",
      "--max-count=" + maxStyleCommits,
      "-z",
      "--format=%s",
      head,
      "--",
    ]);
    for (const subject of log.stdout.toString().split("\0"))
      if (subject) work.comparison.commits.push({ subject, body: "" });
  }
  const cached = staged || (!head && (await work.isStaged()));
  if (head || cached)
    await addTracked(
      work,
      [...(cached ? ["--cached"] : []), ...(head ? [head] : [])],
      dataPath,
      only,
    );
  if (!staged) await addUntracked(work, location, dataPath, only);
  return work.comparison;
}

/** What the branch has that `base` has not, and the commit it is compared with, if there is one. */
export async function compareBranch(
  location: ForgeLocation,
  remote: string,
  base: string,
  includeChanges: boolean,
  dataPath?: string,
  paths?: readonly string[],
) {
  const work = newComparison(location);
  const { comparison, git } = work;
  const from = (start: string | null) => ({ comparison, start });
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
  if (!includeChanges && (!head || start === head)) return from(start);
  if (includeChanges && paths) {
    const only = new Set(paths);
    if (head && start && start !== head)
      await addTracked(work, [start, head], dataPath, undefined, only);
    if (start) await addTracked(work, [start], dataPath, only);
    await addUntracked(work, location, dataPath, only);
    return from(start);
  }
  const staged = includeChanges && (await work.isStaged());
  if (head || staged)
    await addTracked(
      work,
      [
        ...(staged ? ["--cached"] : []),
        ...(start ? [start] : []),
        ...(!includeChanges && head ? [head] : []),
      ],
      dataPath,
    );
  if (includeChanges && !staged) await addUntracked(work, location, dataPath);
  return from(start);
}

async function addTracked(
  { comparison, git }: Work,
  between: readonly string[],
  dataPath: string | undefined,
  only?: ReadonlySet<string>,
  exclude?: ReadonlySet<string>,
) {
  const command = [...diffCommand, ...between];
  const output = await git(
    excludingData(
      [...command, ...summaryOptions, "--no-renames", "--raw", "--numstat", "-z"],
      dataPath,
    ),
  );
  comparison.more ||= output.cut;
  const fields = output.stdout.toString("latin1").split("\0");
  let index = 0;
  while (fields[index]?.startsWith(":") && index + 2 < fields.length) index += 2;
  for (let i = 0; 2 * i < index; i++) {
    const letter = fields[2 * i].slice(-1);
    const bytes = Buffer.from(fields[2 * i + 1], "latin1");
    const path = decodeLine(bytes);
    if (only && !(path && only.has(path))) continue;
    if (path && exclude?.has(path)) continue;
    if (++comparison.total > maxProposalFiles) continue;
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
        if (hasSecretName(path)) return { counts, omitted: secretOmission };
        if (!wantPatch) return { counts };
        const args = [...command, ...patchOptions, "--no-renames"];
        const patch = await git(excludingData(args, dataPath, "", path));
        return { counts, ...patchText(patch.stdout, patch.cut) };
      },
    });
  }
}

async function addUntracked(
  { comparison, git }: Work,
  location: ForgeLocation,
  dataPath: string | undefined,
  only?: ReadonlySet<string>,
) {
  const cwd = location.repository.root;
  const untracked = await git(
    excludingData(["ls-files", "--others", "--exclude-standard", "-z"], dataPath),
  );
  if (untracked.cut) comparison.more = true;
  const { stdout } = untracked;
  const paths: Buffer[] = [];
  for (let from = 0; from < stdout.length;) {
    const end = stdout.indexOf(0, from);
    if (end < 0) break;
    paths.push(stdout.subarray(from, end));
    from = end + 1;
  }
  const secrets = new Set(await likelySecrets(cwd, paths));
  for (const bytes of paths) {
    if (secrets.has(bytes)) continue;
    const path = decodeLine(bytes);
    if (only && !(path && only.has(path))) continue;
    if (++comparison.total > maxProposalFiles) continue;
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
