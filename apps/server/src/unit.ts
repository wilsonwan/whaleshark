/** The name of the user unit. One is installed per user, and it serves the default data folder. */
export const unitName = "whaleshark-server.service";

/** The tag of the server's lines in the journal. */
export const journalTag = "whaleshark-server";

/**
 * Quotes one word of an `ExecStart=` line by systemd's rules: the word is double-quoted, a
 * backslash and a double quote are escaped with a backslash, `%` is written `%%` so it is not
 * read as a specifier, `$` is written `$$` so it is not read as a variable, and control
 * characters are written as `\xNN`.
 */
export function quoteExecWord(word: string): string {
  let quoted = '"';
  for (const char of word) {
    const code = char.codePointAt(0) ?? 0;
    if (char === "\\" || char === '"') quoted += `\\${char}`;
    else if (char === "%") quoted += "%%";
    else if (char === "$") quoted += "$$";
    else if (code < 0x20 || code === 0x7f) quoted += `\\x${code.toString(16).padStart(2, "0")}`;
    else quoted += char;
  }
  return `${quoted}"`;
}

export interface UnitOptions {
  /** The absolute path of the Node that runs the server. */
  nodePath: string;
  /** The absolute path of the server's entry file. */
  entryPath: string;
}

/**
 * The text of the user unit. It uses no directive newer than systemd 240. The server is restarted
 * two seconds after any exit but a clean stop (0) or a usage error (2), which means the unit itself
 * is wrong, and the start limit is off so it never stops retrying.
 */
export function unitText({ nodePath, entryPath }: UnitOptions): string {
  const execStart = [
    quoteExecWord(nodePath),
    "--disable-sigusr1",
    quoteExecWord(entryPath),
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
RestartPreventExitStatus=2
KillSignal=SIGTERM
TimeoutStopSec=10
SyslogIdentifier=${journalTag}

[Install]
WantedBy=default.target
`;
}
