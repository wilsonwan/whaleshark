import { folderMode } from "./private-files.ts";
import { randomUUID } from "node:crypto";
import { mkdirSync, renameSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { errorCode, noFolderFeature, type ParsedParams } from "@whaleshark/protocol";
import { bestEffort } from "./best-effort.ts";
import type { Folders } from "./folders.ts";
import { folderBytes, removeFolderTree } from "./folder-removal.ts";
import { MethodError } from "./method-error.ts";
import { folderMissing } from "./project-relocation.ts";
import { projectSessionIds } from "./project-records.ts";
import type { Projects, StoredProject } from "./projects.ts";
import type { Sessions } from "./sessions.ts";

export const privateRoot = (dataDir: string) => join(dataDir, "without-folder");

function withPrivateFolder<T>(dataDir: string, use: (path: string, id: string) => T) {
  const id = randomUUID();
  const root = privateRoot(dataDir);
  const path = join(root, id);
  mkdirSync(root, { recursive: true, mode: folderMode(root) });
  mkdirSync(path, { mode: folderMode(path) });
  try {
    return use(path, id);
  } catch (error) {
    bestEffort(() => rmdirSync(path));
    throw error;
  }
}

export function startWithoutFolder(
  dataDir: string,
  projects: Projects,
  sessions: Sessions,
  params: ParsedParams<"sessions.start">,
) {
  sessions.checkStart(params, true);
  return withPrivateFolder(dataDir, (path, id) => {
    const project = projects.add(path, "ask", id);
    try {
      return sessions.start({ ...params, project: project.id });
    } catch (error) {
      bestEffort(() => projects.takeBack(id));
      throw error;
    }
  });
}

export function moveToFolder(
  dataDir: string,
  projects: Projects,
  sessions: Sessions,
  params: ParsedParams<"sessions.moveToFolder">,
) {
  const { project, destination } = params;
  const original = projects.get(project);
  const target = projects.get(destination);
  const check = () => {
    if (!original || projects.get(project)?.path !== original.path)
      throw new MethodError(errorCode.notAllowed, "The session’s folder changed. Choose again.");
    if (destination === noFolderFeature) {
      if (original.withoutFolder)
        throw new MethodError(errorCode.notAllowed, "This session already has no folder.");
      return;
    }
    const current = projects.get(destination);
    if (
      !current ||
      current.path !== target?.path ||
      current.archived ||
      current.withoutFolder ||
      destination === project ||
      folderMissing(projects, destination)
    )
      throw new MethodError(
        errorCode.notAllowed,
        "Choose another available folder on this computer.",
      );
  };
  return sessions.recoverFolder(params, check, (worktree) => {
    const binding = { session: params.session, project, worktree };
    if (destination !== noFolderFeature) {
      projects.bindSession(destination, binding);
      return destination;
    }
    return withPrivateFolder(dataDir, (path, id) => projects.add(path, "ask", id, binding).id);
  });
}

export function continueWithoutFolder(
  dataDir: string,
  projects: Projects,
  sessions: Sessions,
  params: ParsedParams<"sessions.continueWithoutFolder">,
) {
  const { project } = params;
  const original = projects.get(project);
  const check = () => {
    if (
      !original ||
      original.withoutFolder ||
      projects.get(project)?.path !== original.path ||
      !folderMissing(projects, project)
    )
      throw new MethodError(
        errorCode.notAllowed,
        "The original folder is no longer missing. Check it again.",
      );
  };
  return sessions.recoverFolder(params, check, () =>
    withPrivateFolder(dataDir, (path, id) => {
      check();
      return projects.add(path, "ask", id, params).id;
    }),
  );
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
  if (project?.withoutFolder)
    mkdirSync(project.path, { recursive: true, mode: folderMode(project.path) });
}

export type ProjectFolder = Pick<StoredProject, "id" | "path" | "withoutFolder">;

export function privateProject<T extends ProjectFolder>(dataDir: string, project: T | undefined) {
  if (
    !project?.withoutFolder ||
    !/^[a-f0-9-]{36}$/.test(project.id) ||
    project.path !== join(privateRoot(dataDir), project.id)
  )
    return undefined;
  return project;
}

/** Whether a stream of work, also an archived one, has the folder as one of its own. */
function belongsToMission(db: DatabaseSync, project: string) {
  return !!db
    .prepare(
      `SELECT 1 FROM missions m, json_each(m.definition, '$.folders') f WHERE f.value = ? LIMIT 1`,
    )
    .get(project);
}

export function checkFolderRemoval(db: DatabaseSync, project: StoredProject | undefined) {
  if (project && belongsToMission(db, project.id))
    throw new MethodError(
      errorCode.notAllowed,
      "This folder belongs to a project. Its files stay with the project.",
    );
}

export async function privateFiles(db: DatabaseSync, project: StoredProject | undefined) {
  if (!project) return {};
  const bytes = await folderBytes(project.path).catch(() => undefined);
  const shared = projectSessionIds(db, project.id).length > 1 || belongsToMission(db, project.id);
  return { folder: { path: project.path, bytes, shared } };
}

export function checkFileDeletion(db: DatabaseSync, project: StoredProject | undefined) {
  checkFolderRemoval(db, project);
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
  if (projectSessionIds(db, project.id).length || belongsToMission(db, project.id)) return false;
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
    if (project?.withoutFolder && !belongsToMission(db, project.id))
      bestEffort(() => rmdirSync(project.path));
  }
}
