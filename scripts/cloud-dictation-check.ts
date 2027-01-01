import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { parseAddress } from "../apps/server/src/dictation/cloud-address.ts";
import { createCloudTranscriber, providers } from "../apps/server/src/dictation/cloud-providers.ts";
import { transcriptText } from "../apps/server/src/dictation/speech-engine.ts";
import { systemSessionClock } from "../apps/server/src/timeline.ts";
import {
  cloudKeySchema,
  cloudModelSchema,
  cloudProviderSchema,
} from "../packages/protocol/src/index.ts";
import { fetchClip, readWav } from "./dictation-check.ts";

const usage =
  "Usage: node scripts/check-cloud-dictation.ts --provider <provider> --key-file <path> [--model <model>] [--address <custom URL>]";

export async function checkCloudDictation(
  args: string[],
  clip = async () => readWav(await fetchClip()),
): Promise<string> {
  let values;
  try {
    ({ values } = parseArgs({
      args,
      options: {
        provider: { type: "string" },
        "key-file": { type: "string" },
        model: { type: "string" },
        address: { type: "string" },
      },
    }));
  } catch {
    throw new Error(usage);
  }
  const chosen = cloudProviderSchema.safeParse(values.provider);
  const path = values["key-file"];
  if (!chosen.success || !path) throw new Error(usage);
  const provider = chosen.data;
  const customAddress = values.address ?? null;
  const model = cloudModelSchema.safeParse(values.model ?? providers[provider].model);
  if (!model.success || (provider === "custom") !== (customAddress !== null))
    throw new Error(usage);
  if (customAddress !== null) parseAddress(customAddress);
  const client = createCloudTranscriber({
    provider,
    customAddress,
    model: model.data,
    clock: systemSessionClock,
    key: () => {
      const key = cloudKeySchema.safeParse(readFileSync(path, "utf8"));
      if (!key.success) throw new Error("The key file must hold only the key, without a newline.");
      return key.data;
    },
  });
  return transcriptText(await client.transcribe(await clip(), [], new AbortController().signal));
}
