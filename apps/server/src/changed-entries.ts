/**
 * The list as it is now, with only the entries named in `changed` taken from the list an app sent.
 * A named entry that the app did not send is removed. A new one comes after the entry it followed
 * in the app's list.
 */
export function withChangedEntries<T>(
  now: readonly T[],
  sent: readonly T[],
  changed: readonly string[],
  nameOf: (entry: T) => string,
): T[] {
  const names = new Set(changed);
  const given = new Map(sent.map((entry) => [nameOf(entry), entry]));
  const entries = now.flatMap((entry) => {
    const name = nameOf(entry);
    if (!names.has(name)) return [entry];
    const next = given.get(name);
    return next === undefined ? [] : [next];
  });
  const placeOf = (entry: T) => entries.findIndex((other) => nameOf(other) === nameOf(entry));
  sent.forEach((entry, index) => {
    if (!names.has(nameOf(entry)) || placeOf(entry) >= 0) return;
    const before = sent.slice(0, index).findLast((earlier) => placeOf(earlier) >= 0);
    entries.splice(before === undefined ? 0 : placeOf(before) + 1, 0, entry);
  });
  return entries;
}
