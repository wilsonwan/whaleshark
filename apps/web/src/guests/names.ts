const key = "whaleshark.guests.names";
const kept = 12;

/** The names of guests that were used in this app, the latest first. */
export function usedNames(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(value) ? value.filter((name) => typeof name === "string") : [];
  } catch {
    return [];
  }
}

export function noteName(name: string) {
  const names = [name, ...usedNames().filter((other) => other !== name)].slice(0, kept);
  try {
    localStorage.setItem(key, JSON.stringify(names));
  } catch {
    return;
  }
}
