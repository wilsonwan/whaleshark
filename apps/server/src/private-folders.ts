import { randomUUID } from "node:crypto";
import { mkdirSync, renameSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { errorCode, type ParsedParams } from "@whaleshark/protocol";
import { bestEffort } from "./best-effort.ts";
import type { Folders } from "./folders.ts";
import { folderBytes, removeFolderTree } from "./folder-removal.ts";
import { MethodError } from "./method-error.ts";
import { projectSessionIds } from "./project-records.ts";
import type { Projects, StoredProject } from "./projects.ts";
import type { Sessions } from "./sessions.ts";

export const privateRoot = (dataDir: string) => join(dataDir, "without-folder");

export function startWithoutFolder(
  dataDir: string,
  projects: Projects,
  sessions: Sessions,
  params: ParsedParams<"sessions.start">,
) {
  const id = randomUUID();
  const root = privateRoot(dataDir);
  const path = join(root, id);
  sessions.checkStart(params, true);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  mkdirSync(path, { mode: 0o700 });
  try {
    const project = projects.add(path, "ask", id);
    return sessions.start({ ...params, project: project.id });
  } catch (error) {
    bestEffort(() => rmdirSync(path));
    throw error;
  }
}

export async function movePrivateFolder(
  session: string,
  { name, parent }: ParsedParams<"projects.create">,
  projects: Projects,
  sessions: Sessions,
  folders: Folders,
) {
  const release = sessions.claimMove(session);
  try {
    const owner = sessions.moveOwner(session);
    const project = projects.get(owner.project);
    if (!project?.withoutFolder)
      throw new MethodError(errorCode.invalidParams, "This session already has a folder.");
    const path = await folders.destination(name, parent);
    projects.checkAdd(path);
    return await sessions.protectSource(
      project.path,
      async () => true,
      async () => {
        await sessions.closeForPromotion(project.id);
        try {
          renameSync(project.path, path);
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code === "ENOTEMPTY" || code === "EEXIST" || code === "ENOTDIR")
            throw new MethodError(errorCode.alreadyExists, "Choose an empty folder or a new name.");
          throw new MethodError(
            errorCode.failed,
            "Could not move the folder. Choose a writable place on the same drive.",
          );
        }
        try {
          return projects.promote(project, path);
        } catch (error) {
          renameSync(path, project.path);
          throw error;
        }
      },
    );
  } finally {
    release();
  }
}

export function restorePrivateFolder(project: StoredProject | undefined) {
  if (project?.withoutFolder) mkdirSync(project.path, { recursive: true, mode: 0o700 });
}

export function privateProject(dataDir: string, project: StoredProject | undefined) {
  if (
    !project?.withoutFolder ||
    !/^[a-f0-9-]{36}$/.test(project.id) ||
    project.path !== join(privateRoot(dataDir), project.id)
  )
    return undefined;
  return project;
}

export async function privateFiles(db: DatabaseSync, project: StoredProject | undefined) {
  if (!project) return {};
  const bytes = await folderBytes(project.path).catch(() => undefined);
  return {
    folder: { path: project.path, bytes, shared: projectSessionIds(db, project.id).length > 1 },
  };
}

export function checkFileDeletion(db: DatabaseSync, project: StoredProject | undefined) {
  if (!project || projectSessionIds(db, project.id).length !== 1)
    throw new MethodError(
      errorCode.notAllowed,
      "Only the last session in a private folder can delete its files.",
    );
}

export async function clearPrivateFolder(
  db: DatabaseSync,
  project: StoredProject,
  deleteFiles: boolean,
) {
  if (projectSessionIds(db, project.id).length) return false;
  try {
    await removeFolderTree(project.path, deleteFiles ? "delete" : "keep");
    return true;
  } catch {
    return false;
  }
}

export function cleanPrivateFolders(
  db: DatabaseSync,
  projects: Projects,
  now: number,
  days: number,
) {
  const cutoff = now - days * 86_400_000;
  const archived = db.prepare(`SELECT project_id FROM sessions GROUP BY project_id
    HAVING count(*) = count(archived_at) AND max(archived_at) < ?`);
  for (const row of archived.all(cutoff)) {
    const project = projects.get(String(row.project_id));
    if (project?.withoutFolder) bestEffort(() => rmdirSync(project.path));
  }
}
