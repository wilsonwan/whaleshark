import type { PairedPhone, PhoneByHand } from "@whaleshark/protocol";

export interface PhonesAt {
  /** The computer's connection. */
  id: string;
  name: string;
  phones: readonly PairedPhone[];
  byHand: readonly PhoneByHand[];
}

export interface PhonePlace {
  computer: { id: string; name: string };
  /** The phone's line there, when Whaleshark wrote one. */
  listed?: PairedPhone;
  /** Its connection there over a line that Whaleshark did not write. */
  byHand?: PhoneByHand;
}

export interface PhoneRow {
  id: string;
  name: string;
  device: "phone" | "computer";
  places: PhonePlace[];
  /** The names of the computers it is connected to now. */
  connectedTo: string[];
  lastConnectedAt: number | null;
}

export const connectedAt = ({ listed, byHand }: PhonePlace) => !!byHand || !!listed?.connected;

/** One row for each public key, or for each phone and computer when the key is not known. */
export function phoneRows(computers: readonly PhonesAt[]): PhoneRow[] {
  const places = new Map<string, PhonePlace[]>();
  const placesOf = (id: string) => {
    const found = places.get(id) ?? [];
    places.set(id, found);
    return found;
  };
  for (const { id, name, phones, byHand } of computers) {
    const computer = { id, name };
    for (const listed of phones)
      placesOf(listed.key ?? `${id} ${listed.id}`).push({ computer, listed });
    for (const phone of byHand) {
      const known = placesOf(phone.key ?? `${id} by hand ${phone.id}`);
      const here = known.find((place) => place.computer.id === id);
      if (here) here.byHand = phone;
      else known.push({ computer, byHand: phone });
    }
  }
  return [...places].map(([id, at]) => rowOf(id, at)).sort(byConnection);
}

function rowOf(id: string, places: PhonePlace[]): PhoneRow {
  const listed = places.flatMap((place) => place.listed ?? []);
  const times = listed.flatMap(({ lastConnectedAt }) => lastConnectedAt ?? []);
  return {
    id,
    name: listed[0]?.name ?? places.flatMap(({ byHand }) => byHand?.name ?? [])[0]!,
    device: listed.some(({ device }) => device === "computer") ? "computer" : "phone",
    places,
    connectedTo: [...new Set(places.filter(connectedAt).map(({ computer }) => computer.name))],
    lastConnectedAt: times.length ? Math.max(...times) : null,
  };
}

function byConnection(a: PhoneRow, b: PhoneRow): number {
  return (
    Number(b.connectedTo.length > 0) - Number(a.connectedTo.length > 0) ||
    (b.lastConnectedAt ?? 0) - (a.lastConnectedAt ?? 0) ||
    a.name.localeCompare(b.name)
  );
}
