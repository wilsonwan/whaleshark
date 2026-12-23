import {
  errorCode,
  readAloudServices,
  type ParsedParams,
  type ReadAloudCloud,
  type ReadAloudCloudVoice,
  type ReadAloudService,
} from "@whaleshark/protocol";
import { join } from "node:path";
import { z } from "zod";
import { CloudAccess } from "../dictation/cloud-access.ts";
import { checkAddress, parseAddress } from "../dictation/cloud-address.ts";
import { readJsonFile, writeJsonFile } from "../dictation/json-file.ts";
import { readMachineName } from "../machine.ts";
import { MethodError } from "../method-error.ts";
import type { SessionClock } from "../timeline.ts";
import {
  modelsOf,
  sayWith,
  services,
  voicesOf,
  type CloudModel,
  type CloudVoice,
} from "./cloud-services.ts";

export interface CloudVoicesOptions {
  dataDir: string;
  clock: SessionClock;
  log: (line: string) => void;
  /** Takes the place of each service's own origin, for tests. */
  origin?: string;
}

const settingsSchema = z.object({ customAddress: z.string().nullable() });

/** The services that dictation may hold a key for too. */
const dictationHas = (service: ReadAloudService) =>
  service === "xai" || service === "groq" || service === "openrouter" ? service : undefined;

/** The services that read aloud: their keys, what the person allowed, and requests to them. */
export class CloudVoices {
  readonly #options: CloudVoicesOptions;
  readonly #access: CloudAccess;
  readonly #settingsPath: string;
  #customAddress: string | null;

  constructor(options: CloudVoicesOptions) {
    this.#options = options;
    const folder = join(options.dataDir, "read-aloud", "cloud");
    this.#access = new CloudAccess(folder, "reading aloud", options.log);
    this.#settingsPath = join(folder, "settings.json");
    this.#customAddress = this.#savedAddress();
  }

  state(): ReadAloudCloud {
    return {
      customAddress: this.#customAddress,
      services: readAloudServices.map((id) => {
        const { hasModels, model, voice } = services[id];
        return {
          id,
          keySet: this.#access.readKey(id) !== undefined,
          consented: this.#consented(id),
          hasModels,
          model,
          voice,
        };
      }),
    };
  }

  async configure({ customAddress }: ParsedParams<"readAloud.configure">): Promise<void> {
    if (customAddress !== null) await checkAddress(customAddress);
    if (customAddress === this.#customAddress) return;
    this.#access.consent("custom", null, false, this.#now());
    writeJsonFile(this.#settingsPath, { customAddress });
    this.#customAddress = customAddress;
  }

  setKey(service: ReadAloudService, key: string): void {
    this.#access.setKey(service, key);
  }

  useDictationKey(service: ReadAloudService): void {
    const same = dictationHas(service);
    const folder = join(this.#options.dataDir, "dictation");
    const key = same && new CloudAccess(folder, "dictation", this.#options.log).readKey(same);
    if (!key)
      throw new MethodError(
        errorCode.notFound,
        `Dictation has no key for ${services[service].name} on this computer.`,
      );
    this.#access.setKey(service, key);
  }

  removeKey(service: ReadAloudService): void {
    this.#access.removeKey(service);
  }

  consent({ service, address, given }: ParsedParams<"readAloud.consent">): void {
    if (given && service === "custom" && address !== this.#customAddress)
      throw new MethodError(
        errorCode.invalidParams,
        "Consent must name the current custom address.",
      );
    this.#access.consent(service, address ?? null, given, this.#now());
  }

  /** Throws unless text may go to the service now. */
  check(service: ReadAloudService): void {
    this.#key(service);
  }

  models(service: ReadAloudService, signal: AbortSignal): Promise<CloudModel[]> {
    this.check(service);
    return modelsOf(service, this.#accessTo(service, signal));
  }

  voices(
    service: ReadAloudService,
    model: string | null,
    signal: AbortSignal,
  ): Promise<CloudVoice[]> {
    this.check(service);
    return voicesOf(service, model, this.#accessTo(service, signal));
  }

  say(voice: ReadAloudCloudVoice, text: string, signal: AbortSignal): Promise<Int16Array> {
    return sayWith(voice, text, this.#accessTo(voice.service, signal));
  }

  #accessTo(service: ReadAloudService, signal: AbortSignal) {
    const { clock, origin } = this.#options;
    return {
      key: () => this.#key(service),
      customAddress: this.#customAddress,
      clock,
      signal,
      ...(origin && { origin }),
    };
  }

  #key(service: ReadAloudService): string {
    const { name } = services[service];
    if (!this.#consented(service))
      throw new MethodError(
        errorCode.cloudConsentNeeded,
        `Allow ${name} in Read aloud settings on ${readMachineName()} before reading with it.`,
      );
    const key = this.#access.readKey(service);
    if (!key)
      throw new MethodError(
        errorCode.cloudKeyMissing,
        `No key is set for ${name}. Set one in Read aloud settings on ${readMachineName()}.`,
      );
    return key;
  }

  #consented(service: ReadAloudService) {
    return (
      (service !== "custom" || this.#customAddress !== null) &&
      this.#access.consented(service, this.#customAddress)
    );
  }

  #now() {
    return new Date(this.#options.clock.now()).toISOString();
  }

  #savedAddress(): string | null {
    try {
      const saved = readJsonFile(this.#settingsPath);
      if (saved === undefined) return null;
      const { customAddress } = settingsSchema.parse(saved);
      if (customAddress !== null) parseAddress(customAddress);
      return customAddress;
    } catch {
      this.#options.log("Ignoring the unreadable settings of the cloud voices");
      return null;
    }
  }
}
