import { join, resolve, sep } from "node:path";

/** The socket's file name inside the data folder, as the server makes it. */
export const socketFileName = "server.sock";

const dataDirSwitch = "--data-dir=";

/**
  The data folder the app connects to: the one given by `--data-dir=<path>` on the command line,
  resolved against the working folder, or `~/.whaleshark`. The app never creates it. The last
  switch counts. One with no path, or with the path as a separate argument, throws, so that a launcher that lost the path never points the
  app at the user's own data folder by accident.
*/
export function dataDirFromArgs(argv: readonly string[], cwd: string, home: string): string {
  let given: string | undefined;
  for (const arg of argv) {
    if (arg.startsWith(dataDirSwitch)) given = arg.slice(dataDirSwitch.length);
    else if (arg === "--data-dir") given = "";
  }
  if (given === undefined) return join(home, ".whaleshark");
  if (given.trim() === "") throw new Error("--data-dir= needs a path, as in --data-dir=<path>");
  return resolve(cwd, given);
}

export function socketPathFor(dataDir: string): string {
  return join(dataDir, socketFileName);
}

/** A path for people, with the home folder shown as `~`. */
export function displayPath(path: string, home: string): string {
  if (home && home !== sep) {
    if (path === home) return "~";
    if (path.startsWith(home + sep)) return "~" + path.slice(home.length);
  }
  return path;
}
