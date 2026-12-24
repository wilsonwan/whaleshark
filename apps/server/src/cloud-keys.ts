import {
  cloudProviders,
  errorCode,
  readAloudServices,
  type KeySharing,
} from "@whaleshark/protocol";
import { join } from "node:path";
import { CloudAccess, type Service } from "./dictation/cloud-access.ts";
import { providers } from "./dictation/cloud-providers.ts";
import { MethodError } from "./method-error.ts";

const sharedCompanies = ["xai", "groq", "openrouter"] as const;
type SharedCompany = (typeof sharedCompanies)[number];

const isShared = (service: Service): service is SharedCompany =>
  sharedCompanies.some((company) => company === service);

/**
 * The keys one feature uses. For a company that both features know, a feature without a key of its
 * own uses the other's.
 */
export class FeatureKeys {
  readonly access: CloudAccess;
  readonly #settings: string;
  readonly #other: () => FeatureKeys;
  readonly #listeners = new Set<() => void>();

  constructor(access: CloudAccess, settings: string, other: () => FeatureKeys) {
    this.access = access;
    this.#settings = settings;
    this.#other = other;
  }

  read(service: Service): string | undefined {
    return this.access.readKey(service) ?? this.#othersKey(service);
  }

  sharing(service: Service): KeySharing | undefined {
    if (!isShared(service)) return undefined;
    const own = this.access.readKey(service) !== undefined;
    const others = this.#othersKey(service) !== undefined;
    if (own) return others ? "separate" : "lent";
    return others ? "borrowed" : undefined;
  }

  /** Keeps a key here. The other feature's own one goes when it is the same key. */
  set(service: Service, key: string): void {
    this.access.setKey(service, key);
    if (this.#othersKey(service) === key) this.#other().access.removeKey(service);
    this.#changed(service);
  }

  /** Gives up the own key for the other feature's. False, with nothing changed, when it has none. */
  useOther(service: Service): boolean {
    if (this.#othersKey(service) === undefined) return false;
    this.access.removeKey(service);
    this.#changed(service);
    return true;
  }

  /** Removes the own key. Fails with `conflict` when the other feature's is used. */
  remove(service: Service): void {
    if (isShared(service) && this.sharing(service) === "borrowed")
      throw new MethodError(
        errorCode.conflict,
        `The key for ${providers[service].name} is kept in ${this.#other().#settings} settings. Remove it there.`,
      );
    this.access.removeKey(service);
    this.#changed(service);
  }

  /** Calls the listener after the other feature changed a key that both may use. */
  onOtherChange(listener: () => void): void {
    this.#listeners.add(listener);
  }

  #othersKey(service: Service): string | undefined {
    return isShared(service) ? this.#other().access.readKey(service) : undefined;
  }

  #changed(service: Service): void {
    if (isShared(service)) for (const listener of this.#other().#listeners) listener();
  }
}

export interface CloudKeys {
  dictation: FeatureKeys;
  readAloud: FeatureKeys;
}

/** Every key of either feature. */
export function allKeys({ dictation, readAloud }: CloudKeys): string[] {
  return [...cloudProviders, ...readAloudServices]
    .flatMap((service) => [dictation.access.readKey(service), readAloud.access.readKey(service)])
    .filter((key) => key !== undefined);
}

export function openCloudKeys(dataDir: string, log: (line: string) => void): CloudKeys {
  const dictation: FeatureKeys = new FeatureKeys(
    new CloudAccess(join(dataDir, "dictation"), "dictation", log),
    "Dictation",
    () => readAloud,
  );
  const readAloud: FeatureKeys = new FeatureKeys(
    new CloudAccess(join(dataDir, "read-aloud", "cloud"), "reading aloud", log),
    "Read aloud",
    () => dictation,
  );
  joinCopies(dictation, readAloud, log);
  return { dictation, readAloud };
}

/** An earlier version copied dictation's key to reading aloud, which made two of one key. */
function joinCopies(dictation: FeatureKeys, readAloud: FeatureKeys, log: (line: string) => void) {
  for (const company of sharedCompanies) {
    const key = readAloud.access.readKey(company);
    if (key === undefined || key !== dictation.access.readKey(company)) continue;
    try {
      readAloud.access.removeKey(company);
    } catch {
      log(`Could not join the two copies of the key for ${company}`);
    }
  }
}
