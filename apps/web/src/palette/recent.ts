const sessionsKey = "whaleshark.palette.sessions";
const commandsKey = "whaleshark.palette.commands";
const kept = 20;

export interface Opened {
  id: string;
  at: number;
}

function read<T>(key: string, fallback: T): T {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
    return value === null ? fallback : (value as T);
  } catch {
    return fallback;
  }
}

function write(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    return;
  }
}

function isOpened(entry: unknown): entry is Opened {
  if (typeof entry !== "object" || entry === null) return false;
  const { id, at } = entry as Partial<Record<keyof Opened, unknown>>;
  return typeof id === "string" && typeof at === "number";
}

/** The sessions opened on this computer, most recent first. */
export function openedSessions(): Opened[] {
  const value = read<unknown>(sessionsKey, []);
  return Array.isArray(value) ? value.filter(isOpened) : [];
}

export function noteSession(id: string, at = Date.now()) {
  write(
    sessionsKey,
    [{ id, at }, ...openedSessions().filter((entry) => entry.id !== id)].slice(0, kept),
  );
}

/** How many times each command ran from the palette on this computer. */
export function commandUses(): Record<string, number> {
  const value = read<unknown>(commandsKey, {});
  return value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(
        Object.entries(value).filter(
          (entry): entry is [string, number] => typeof entry[1] === "number",
        ),
      )
    : {};
}

export function noteCommand(id: string) {
  const uses = commandUses();
  write(commandsKey, { ...uses, [id]: (uses[id] ?? 0) + 1 });
}

/** The commands with the most used first, otherwise in the order given. */
export function byUse<T extends { id: string }>(commands: readonly T[], uses = commandUses()) {
  return commands
    .map((command, index) => ({ command, index }))
    .sort((a, b) => (uses[b.command.id] ?? 0) - (uses[a.command.id] ?? 0) || a.index - b.index)
    .map(({ command }) => command);
}

/**
  The sessions most recently opened on this computer that the state still holds, leaving out
  `current`, newest first.
*/
export function recentSessions<T extends { id: string }>(
  sessions: readonly T[],
  opened: readonly Opened[],
  current: string | undefined,
  limit = 8,
): { session: T; at: number }[] {
  const byId = new Map(sessions.map((session) => [session.id, session]));
  return opened
    .filter((entry) => entry.id !== current)
    .flatMap((entry) => {
      const session = byId.get(entry.id);
      return session ? [{ session, at: entry.at }] : [];
    })
    .slice(0, limit);
}
