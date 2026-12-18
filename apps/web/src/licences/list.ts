export const licencePlaces = ["Desktop", "Server"] as const;
export type LicencePlace = (typeof licencePlaces)[number];

export interface Licence {
  name: string;
  version?: string;
  licence: string;
  /** Where it is used. Empty on Android, where everything is in the app. */
  places: readonly LicencePlace[];
  /** Not in the app: the server downloads it when someone asks for it. */
  downloaded?: boolean;
  source?: string;
  /** The address of the terms the licence names. */
  terms?: string;
  /** The packages the entry stands for, when its name is not the one package. */
  covers?: readonly string[];
  note?: string;
  text: string;
}

export interface LicenceList {
  /** Whaleshark's own licence. */
  own: string;
  /** In alphabetical order. */
  entries: readonly Licence[];
}

export const licenceKey = ({ name, version }: Licence) => `${name} ${version ?? ""}`;

export const licenceLabels = ({ places, downloaded }: Licence): string[] => [
  ...places,
  ...(downloaded ? ["Downloaded on request"] : []),
];

/** The entries whose name, version, licence, labels or packages hold every word of the query. */
export function findLicences(entries: readonly Licence[], query: string): readonly Licence[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return entries.filter((entry) => {
    const { name, version = "", licence, covers = [] } = entry;
    const text = [name, version, licence, ...licenceLabels(entry), ...covers]
      .join(" ")
      .toLowerCase();
    return words.every((word) => text.includes(word));
  });
}
