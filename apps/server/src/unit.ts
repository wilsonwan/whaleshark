/** The name of the user unit. One is installed per user, and it serves the default data folder. */
export const unitName = "whaleshark-server.service";

export const stopSeconds = 130;

export const journalTag = "whaleshark-server";

/**
 * Quotes one argument of an `ExecStart=` line by systemd's rules: the word is double-quoted, a
 * backslash and a double quote are escaped with a backslash, `%` is written `%%` so it is not
 * read as a specifier, `$` is written `$$` so it is not read as a variable, and control
 * characters are written as `\xNN`.
 */
export function quoteExecArgument(word: string): string {
  let quoted = '"';
  for (const char of word) {
    const code = char.codePointAt(0) ?? 0;
    if (char === "\\" || char === '"') quoted += `\\${char}`;
    else if (char === "%") quoted += "%%";
    else if (char === "$") quoted += "$$";
    else if (isControl(char)) quoted += `\\x${code.toString(16).padStart(2, "0")}`;
    else quoted += char;
  }
  return `${quoted}"`;
}

/**
 * Why systemd cannot run an executable at this path, or undefined when it can. systemd takes the
 * executable of an `ExecStart=` line literally, and rejects one that holds a double quote, a
 * backslash or a control character.
 */
export function unusableExecutable(path: string): string | undefined {
  let name: string | undefined;
  for (const char of path) {
    if (char === '"') name = "a double quote";
    else if (char === "\\") name = "a backslash";
    else if (isControl(char)) name = "a control character";
    if (name !== undefined) break;
  }
  if (name === undefined) return undefined;
  return `systemd cannot run an executable whose path holds ${name}: ${JSON.stringify(path)}`;
}

/**
 * Quotes the executable of an `ExecStart=` line. systemd expands no variable in it, so only `%`
 * is escaped, as `%%`. The path must pass `unusableExecutable` first.
 */
export function quoteExecutable(path: string): string {
  const problem = unusableExecutable(path);
  if (problem !== undefined) throw new Error(problem);
  return `"${path.replaceAll("%", "%%")}"`;
}

export interface UnitOptions {
  /** The absolute path of the Node that runs the server. */
  nodePath: string;
  /** The absolute path of the server's entry file. */
  entryPath: string;
}

/**
 * The text of the user unit. It works from systemd 240. `OOMPolicy=` is from systemd 243, and an
 * older one ignores it with a warning. `continue` keeps the service up when the kernel kills one
 * of its processes for memory, where systemd would otherwise stop it whole. The server is restarted
 * two seconds after any exit but a clean stop (0), a usage error (2), which means the unit itself
 * is wrong, a database written by a newer server (5), a failed migration (6) or a damaged or
 * foreign database (7). Each of those needs a person or another server version, so a restart
 * would only repeat it. The start limit is off so the server never stops retrying the others.
 */
export function unitText({ nodePath, entryPath }: UnitOptions): string {
  const execStart = [
    quoteExecutable(nodePath),
    "--disable-sigusr1",
    quoteExecArgument(entryPath),
    "run",
  ].join(" ");
  return `[Unit]
Description=Whaleshark server
StartLimitIntervalSec=0

[Service]
Type=simple
ExecStart=${execStart}
WorkingDirectory=%h
Restart=on-failure
RestartSec=2
RestartPreventExitStatus=2 5 6 7
OOMPolicy=continue
KillSignal=SIGTERM
KillMode=mixed
TimeoutStopSec=${stopSeconds}
SyslogIdentifier=${journalTag}

[Install]
WantedBy=default.target
`;
}

function isControl(char: string): boolean {
  const code = char.codePointAt(0) ?? 0;
  return code < 0x20 || code === 0x7f;
}
