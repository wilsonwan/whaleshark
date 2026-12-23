import {
  cloudProviders,
  errorCode,
  type CloudProvider,
  type DictationState,
  type ModelDownload,
  type ParsedParams,
} from "@whaleshark/protocol";
import { readMachineName } from "../machine.ts";
import { MethodError } from "../method-error.ts";
import type { SessionClock } from "../timeline.ts";
import type { FeatureKeys } from "../cloud-keys.ts";
import type { CloudAccess } from "./cloud-access.ts";
import { createCloudTranscriber, providers } from "./cloud-providers.ts";
import { ProviderReplyError } from "./cloud-request.ts";
import type { DictationHold } from "./dictation.ts";
import type { DictationSettings } from "./settings.ts";

interface CloudChoice {
  provider: CloudProvider;
  customAddress: string | null;
  model: string;
}

export interface CloudEvents {
  cancel(): void;
  notice(text: string): void;
  failure(message: string): void;
}

export function cloudOffer(provider: CloudProvider) {
  return { id: `cloud.${provider}`, liveText: false, wordList: true };
}

export class Cloud {
  readonly access: CloudAccess;
  readonly #keys: FeatureKeys;
  readonly #clock: SessionClock;
  readonly #active = new Map<AbortController, { choice: CloudChoice; events?: CloudEvents }>();

  constructor(keys: FeatureKeys, clock: SessionClock) {
    this.#keys = keys;
    this.access = keys.access;
    this.#clock = clock;
  }

  state(
    settings: DictationSettings,
    voiceDetection: ModelDownload,
  ): NonNullable<DictationState["cloud"]> {
    const { provider, customAddress, cloudFallback, cloudModels } = settings;
    return {
      provider,
      cloudFallback,
      customAddress,
      voiceDetection,
      providers: cloudProviders.map((id) => {
        const keySharing = this.#keys.sharing(id);
        return {
          id,
          model: cloudModels[id] ?? providers[id].model,
          keySet: this.#keys.read(id) !== undefined,
          ...(keySharing && { keySharing }),
          consented: this.access.consented(id, customAddress),
        };
      }),
    };
  }

  consent(
    { provider, address, given }: ParsedParams<"dictation.consent">,
    customAddress: string | null,
  ): void {
    if (given && provider === "custom" && address !== customAddress) {
      throw new MethodError(
        errorCode.invalidParams,
        "Consent must name the current custom address.",
      );
    }
    this.access.consent(
      provider,
      address ?? null,
      given,
      new Date(this.#clock.now()).toISOString(),
    );
    for (const [controller, { choice, events }] of this.#active) {
      if (choice.provider === provider && !this.access.consented(provider, choice.customAddress)) {
        events?.cancel();
        controller.abort();
      }
    }
  }

  choice(settings: DictationSettings): CloudChoice | undefined {
    const { provider, customAddress, cloudModels } = settings;
    if (provider === "local") return undefined;
    const model = cloudModels[provider] ?? providers[provider].model;
    if (!model || (provider === "custom" && !customAddress)) {
      throw new MethodError(
        errorCode.invalidParams,
        "Set the custom address and model in Dictation settings.",
      );
    }
    const choice = { provider, customAddress, model };
    this.#key(choice);
    return choice;
  }

  #key({ provider, customAddress }: CloudChoice): string {
    const name = providers[provider].name;
    if (!this.access.consented(provider, customAddress)) {
      throw new MethodError(
        errorCode.cloudConsentNeeded,
        `Allow ${name} in Dictation settings on ${readMachineName()} before dictating with it.`,
      );
    }
    const key = this.#keys.read(provider);
    if (!key)
      throw new MethodError(
        errorCode.cloudKeyMissing,
        `No key is set for ${name}. Set one in Dictation settings on ${readMachineName()}.`,
      );
    return key;
  }

  async hold(
    choice: CloudChoice,
    loading: Promise<DictationHold>,
    fallback: () => Promise<boolean>,
    events?: CloudEvents,
  ): Promise<DictationHold> {
    const controller = new AbortController();
    const { signal } = controller;
    const provider = createCloudTranscriber({
      ...choice,
      clock: this.#clock,
      key: () => this.#key(choice),
    });
    this.#active.set(controller, { choice, events });
    const local = await loading.catch((error: unknown) => {
      this.#active.delete(controller);
      throw error;
    });
    let usingLocal = false;
    return {
      ...local,
      transcribe: async (pcm, options) => {
        signal.throwIfAborted();
        if (!usingLocal) {
          try {
            return await provider.transcribe(pcm, options.wordList, signal);
          } catch (error) {
            signal.throwIfAborted();
            if (error instanceof MethodError && error.code === errorCode.cloudConsentNeeded) {
              events?.cancel();
              throw error;
            }
            if (!(await fallback())) {
              if (events && error instanceof ProviderReplyError) {
                events.failure(error.message);
                throw new Error(error.logMessage);
              }
              throw error;
            }
            signal.throwIfAborted();
            usingLocal = true;
            events?.notice(`Using the local model: ${providers[choice.provider].name} failed.`);
          }
        }
        return local.transcribe(pcm, options);
      },
      release: () => {
        this.#active.delete(controller);
        controller.abort();
        local.release();
      },
    };
  }

  close(): void {
    for (const controller of this.#active.keys()) controller.abort();
    this.#active.clear();
  }
}
