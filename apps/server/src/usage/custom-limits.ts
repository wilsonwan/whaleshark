import { join } from "node:path";
import {
  cloudKeySchema,
  customLimitsFeature,
  customLimitsSchema,
  errorCode,
  serviceAddressSchema,
  type CustomReading,
  type ParsedParams,
} from "@whaleshark/protocol";
import { z } from "zod";
import { privateLimitSource } from "../dictation/cloud-access.ts";
import { MethodError } from "../method-error.ts";
import type { Call, Handlers } from "../methods.ts";

const configuration = z.object({
  address: serviceAddressSchema,
  name: z.string().min(1).max(2048),
  key: cloudKeySchema.optional(),
  enabled: z.boolean(),
});
type Configuration = z.output<typeof configuration>;

function problem(message: string) {
  return new MethodError(errorCode.failed, message);
}

function parse(bytes: Uint8Array, key?: string) {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw problem("The address did not return valid JSON.");
  }
  const result = customLimitsSchema.safeParse(value);
  if (!result.success) {
    const issue = result.error.issues[0]!;
    if (!issue.path.length) throw problem("Expected a JSON object containing accounts.");
    const path = issue.path.join(".");
    if (issue.code === "custom" && issue.message.startsWith("Duplicate"))
      throw problem(`${issue.message} in ${path}.`);
    throw problem(`Invalid ${path}. Check the custom limits format.`);
  }
  const { accounts } = result.data;
  if (key) {
    for (const account of accounts) {
      for (const entry of [account, ...account.windows]) {
        if (entry.id.includes(key) || entry.label.includes(key))
          throw problem("An ID or label contains the bearer key.");
      }
    }
  }
  return accounts;
}

async function check({ address, key, name }: Configuration): Promise<CustomReading> {
  const signal = AbortSignal.timeout(10_000);
  try {
    const response = await fetch(address, {
      signal,
      credentials: "omit",
      redirect: "manual",
      headers: key ? { Authorization: "Bearer " + key } : {},
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status >= 300 && response.status < 400)
        throw problem("The address redirected the request. Enter the final address.");
      throw problem(`The address returned HTTP ${response.status}.`);
    }
    const bytes = new Uint8Array(256 * 1024);
    let size = 0;
    const reader = response.body?.getReader();
    while (reader) {
      const chunk = await reader.read();
      if (chunk.done) break;
      if (size + chunk.value.length > bytes.length) {
        await reader.cancel();
        throw problem("The answer exceeds 256 KiB.");
      }
      bytes.set(chunk.value, size);
      size += chunk.value.length;
    }
    const accounts = parse(bytes.subarray(0, size), key);
    return { name, state: "ok", accounts, readAt: Date.now(), message: null };
  } catch (error) {
    if (error instanceof MethodError) throw error;
    throw problem(
      signal.aborted
        ? "The address did not answer within 10 seconds."
        : "Cannot reach the address.",
    );
  }
}

export class CustomLimits {
  readonly #file;
  #saved?: Configuration;
  #reading?: CustomReading;
  #pending?: Promise<void>;
  #lastAttempt?: number;
  #delay = 300_000;
  #revision = 0;
  #unreadable = false;

  constructor(dataDir: string) {
    this.#file = privateLimitSource(join(dataDir, "custom-limits"));
    try {
      const text = this.#file.read();
      if (text !== undefined) this.#saved = configuration.parse(JSON.parse(text));
    } catch {
      this.#unreadable = true;
    }
  }

  state() {
    if (this.#unreadable) throw problem("Cannot read the private custom limits file.");
    return {
      address: this.#saved?.address ?? null,
      name: this.#saved?.name ?? null,
      enabled: this.#saved?.enabled ?? false,
      keySet: !!this.#saved?.key,
    };
  }

  #save(next: Configuration, reading?: CustomReading) {
    try {
      this.#file.write(JSON.stringify(next));
    } catch {
      throw problem("Cannot save the private custom limits file.");
    }
    this.#saved = next;
    this.#reading = reading;
    this.#lastAttempt = reading?.readAt ?? undefined;
    this.#delay = 300_000;
    this.#pending = undefined;
  }

  async set({ address, name, key }: ParsedParams<"usage.setLimitSource">) {
    this.state();
    const revision = ++this.#revision;
    const next = {
      address,
      name: name?.trim() || new URL(address).host,
      key:
        key === undefined && address === this.#saved?.address
          ? this.#saved.key
          : (key ?? undefined),
      enabled: true,
    };
    const reading = await check(next);
    if (revision !== this.#revision) throw problem("The limits source changed. Try again.");
    this.#save(next, reading);
    return {};
  }

  enable(enabled: boolean, disconnect = false) {
    this.state();
    this.#revision++;
    const saved = this.#saved;
    if (!saved) throw problem("Add a custom limits source first.");
    if (disconnect || saved.enabled !== enabled) {
      this.#save(
        { ...saved, enabled, key: disconnect ? undefined : saved.key },
        disconnect ? undefined : this.#reading,
      );
      this.#lastAttempt = undefined;
    }
    return {};
  }

  async read(refresh = false) {
    this.state();
    const saved = this.#saved;
    if (!saved?.enabled) return { source: null };
    const last = this.#reading;
    const now = Date.now();
    const previous = this.#lastAttempt;
    const reset =
      previous !== undefined &&
      last?.accounts.some((account) =>
        account.windows.some(
          ({ resetsAt }) => resetsAt !== null && resetsAt > previous && resetsAt <= now,
        ),
      );
    const due = previous === undefined || now < previous || now - previous >= this.#delay;
    if (!this.#pending && (refresh || reset || due)) {
      this.#pending = check(saved)
        .then((reading) => {
          if (saved !== this.#saved) return;
          this.#reading = reading;
          this.#delay = 300_000;
        })
        .catch((error: unknown) => {
          if (saved !== this.#saved) return;
          this.#delay = last?.state === "failed" ? Math.min(3_600_000, this.#delay * 2) : 300_000;
          this.#reading = {
            name: saved.name,
            state: "failed",
            accounts: last?.accounts ?? [],
            readAt: last?.readAt ?? null,
            message: error instanceof MethodError ? error.message : "Cannot read custom limits.",
          };
        })
        .finally(() => {
          if (saved !== this.#saved) return;
          this.#lastAttempt = Date.now();
          this.#pending = undefined;
        });
    }
    await this.#pending;
    return { source: this.#saved?.enabled ? (this.#reading ?? null) : null };
  }
}

function supported(call: Call) {
  if (!call.features?.includes(customLimitsFeature))
    throw new MethodError(errorCode.unsupported, "This connection cannot use custom limits.");
}

export function customLimitHandlers(dataDir: string) {
  const limits = new CustomLimits(dataDir);
  return {
    "usage.limitSource": (_, call) => {
      supported(call);
      return limits.state();
    },
    "usage.setLimitSource": (params, call) => {
      supported(call);
      return limits.set(params);
    },
    "usage.enableLimitSource": ({ enabled }, call) => {
      supported(call);
      return limits.enable(enabled);
    },
    "usage.disconnectLimitSource": (_, call) => {
      supported(call);
      return limits.enable(false, true);
    },
    "usage.customLimits": ({ refresh }, call) => {
      supported(call);
      return limits.read(refresh);
    },
  } satisfies Partial<Handlers>;
}
