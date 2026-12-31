import { fileMode, writePrivateText } from "./private-files.ts";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  errorCode,
  gitHubRepositoryMethods,
  type GitTarget,
  type ParsedParams,
} from "@whaleshark/protocol";
import { MethodError } from "./method-error.ts";

function progressFile(dataDir: string, gitDir: string) {
  const file = join(dataDir, "github-" + createHash("sha256").update(gitDir).digest("hex"));
  fileMode(file);
  const saved = existsSync(file) ? readFileSync(file, "utf8").split("\n") : null;
  return { file, saved };
}

export function unfinishedCreation(
  dataDir: string,
  gitDir: string,
  target: GitTarget,
  origin?: string,
) {
  if (!origin?.startsWith("https://github.com/")) return;
  const { saved } = progressFile(dataDir, gitDir);
  if (!saved?.[2]) return;
  const [path, visibility] = saved[0]!.split(" ");
  if (!path || origin !== `https://github.com/${path}.git`) return;
  const [owner, name] = path.split("/");
  if (path !== owner + "/" + name) return;
  return gitHubRepositoryMethods["git.putOnGitHub"].params.parse({
    target,
    owner,
    name,
    private: visibility === "private",
  });
}

export function creationProgress(
  dataDir: string,
  gitDir: string,
  params: ParsedParams<"git.putOnGitHub">,
) {
  const { file, saved } = progressFile(dataDir, gitDir);
  const path = params.owner + "/" + params.name;
  const target = path + " " + (params.private ? "private" : "public");
  if (saved && (saved[0] !== target || !saved[1]))
    throw new MethodError(
      errorCode.gitFailed,
      `Finish putting ${saved[0]} on GitHub first. Use the same owner, name and visibility.`,
    );
  const marker = saved?.[1] ?? "Whaleshark " + randomUUID();
  function save(id: string) {
    writePrivateText(file + ".new", [target, marker, id].join("\n"));
    renameSync(file + ".new", file);
  }
  return {
    pending: !!saved,
    marker,
    id: saved?.[2],
    save,
    clear: () => rmSync(file, { force: true }),
  };
}
