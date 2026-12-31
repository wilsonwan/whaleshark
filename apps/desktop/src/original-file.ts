import { spawn } from "node:child_process";
import { access, constants, lstat, realpath, stat } from "node:fs/promises";
import { join, relative, isAbsolute, sep, win32 } from "node:path";
import { methods } from "@whaleshark/protocol";
import { dialog, shell, type BrowserWindow } from "electron";
import type { MachineServers } from "./ssh/machines";
import { localMachine } from "./server-state";
import type { LinuxHere } from "./wsl/local";

export function linuxShare(folder: string, system: string) {
  if (!/^[\w.-]+$/.test(system) || /^\.+$/.test(system) || !folder.startsWith("/")) return;
  const parts = folder.slice(1).split("/");
  if (parts.some((part) => !part || /[\\:*?"<>|\p{Cc}]|[. ]$/u.test(part))) return;
  return win32.join("\\\\wsl.localhost\\", system, ...parts);
}

export async function insideFolder(root: string, path: string) {
  if (!isAbsolute(root)) return;
  const base = await realpath(root);
  let file = base;
  for (const part of path.split("/")) {
    if (
      !part ||
      part === "." ||
      part === ".." ||
      (process.platform === "win32" && /[\\:*?"<>|\p{Cc}]|[. ]$/u.test(part))
    )
      return;
    file = join(file, part);
    if ((await lstat(file)).isSymbolicLink()) return;
  }
  const target = await realpath(file);
  const child = relative(base, target);
  if (
    !child ||
    child === ".." ||
    child.startsWith(".." + sep) ||
    isAbsolute(child) ||
    !(await stat(target)).isFile()
  )
    return;
  await access(target, constants.R_OK);
  return target;
}

export async function originalFile(
  server: MachineServers,
  connection: number,
  source: { session: string; path: string },
  version: string | undefined,
  linux?: LinuxHere,
) {
  const request = async (method: string, params: unknown) => {
    const reply = await server.request(method, params, undefined, localMachine, connection);
    if (
      reply.outcome !== "result" ||
      reply.machine !== localMachine ||
      reply.connection !== connection
    )
      throw new Error("File unavailable");
    return reply.result;
  };
  const { entities, reset } = methods["directory.subscribe"].result.parse(
    await request("directory.subscribe", {}),
  );
  if (!reset) return;
  const session = (id: string) => entities.find((row) => row.kind === "session" && row.id === id);
  let owner = session(source.session);
  for (
    let depth = 0;
    depth < 8 && owner?.kind === "session" && !owner.data.worktree && owner.data.parent;
    depth++
  )
    owner = session(owner.data.parent);
  if (owner?.kind !== "session" || owner.data.archivedAt != null) return;
  const { project, worktree } = owner.data;
  const row = entities.find((item) => item.kind === "project" && item.id === project);
  if (row?.kind !== "project" || "removed" in row.data) return;
  let folder = row.data.path;
  if (worktree) {
    const details = methods["sessions.worktree"].result.parse(
      await request("sessions.worktree", { session: owner.id }),
    );
    if (details.state !== "ready") return;
    folder = details.sessionFolder;
  }
  if (process.platform === "win32") {
    const state = linux?.state;
    const system = state?.systems.find((item) => item.id === state.chosen);
    const share = system && linuxShare(folder, system.name);
    if (!share) return;
    folder = share;
  }
  const page = methods["media.read"].result.parse(
    await request("media.read", { source, version, offset: 0, length: 1 }),
  );
  const file = await insideFolder(folder, source.path);
  if (!file) return;
  const info = await stat(file, { bigint: true });
  if (Number(info.size) !== page.size || (version !== undefined && version !== page.version))
    return;
  if (
    process.platform === "linux" &&
    page.version !== [info.dev, info.ino, info.size, info.mtimeNs].join("-")
  )
    return;
  return file;
}

export async function useOriginal(
  window: BrowserWindow,
  action: "editor" | "reveal" | "available",
  verify: () => Promise<string | undefined>,
) {
  let editor: string | undefined;
  if (action === "editor") {
    const choice = await dialog.showOpenDialog(window, {
      title: "Choose an editor",
      buttonLabel: "Open in editor",
      properties: ["openFile"],
      ...(process.platform === "win32" && {
        filters: [{ name: "Applications", extensions: ["exe"] }],
      }),
    });
    if (choice.canceled) return "stopped";
    editor = choice.filePaths[0];
    if (
      !editor ||
      !isAbsolute(editor) ||
      (process.platform === "win32" && !/^[a-z]:\\.*\.exe$/i.test(editor))
    )
      return "editor";
    await access(editor, constants.X_OK);
  }
  const file = await verify();
  if (!file) return "missing";
  if (action === "reveal") shell.showItemInFolder(file);
  if (editor) {
    const [program, target] = await Promise.all([stat(editor), stat(file)]);
    if (!program.isFile() || (program.dev === target.dev && program.ino === target.ino))
      return "editor";
    const chosen = editor;
    await new Promise<void>((resolve, reject) => {
      const child = spawn(chosen, [file], { detached: true, stdio: "ignore", shell: false });
      child.once("error", reject);
      child.once("spawn", () => {
        child.unref();
        resolve();
      });
    });
  }
  return "done";
}
