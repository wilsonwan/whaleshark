import { request as http } from "node:http";
import { request as https } from "node:https";
import { join } from "node:path";
import {
  errorCode,
  titleModelSchema,
  type ParsedParams,
  type TitleApi,
} from "@whaleshark/protocol";
import { z } from "zod";
import { CloudAccess } from "./dictation/cloud-access.ts";
import { MethodError } from "./method-error.ts";
import {
  baseInstructions,
  cleanUp,
  commitText,
  pullRequest,
  shortTextPrompt,
  titlePrompt,
  withAdded,
} from "./session-title.ts";

type Endpoint = Omit<TitleApi, "model">;
const anthropicLimits = {
  title: 4096,
  branchName: 4096,
  pullRequestText: 8192,
  commitText: 4096,
  cleanUp: 8192,
};
type Operation = keyof typeof anthropicLimits;
const chat = z.object({
  choices: z
    .array(
      z.object({ finish_reason: z.literal("stop"), message: z.object({ content: z.string() }) }),
    )
    .length(1),
});
const message = z.object({
  stop_reason: z.enum(["end_turn", "stop_sequence"]),
  content: z.array(z.object({ type: z.literal("text"), text: z.string() })),
});
const page = z.object({
  data: z.array(z.object({ id: titleModelSchema })),
  has_more: z.boolean().optional(),
  last_id: titleModelSchema.nullish(),
});
const malformed = "The model API returned an invalid answer.";
const missing = "Set a model API connection first.";

function failure(message: string) {
  return new MethodError(errorCode.failed, message);
}

function statusMessage(status: number) {
  if (status >= 300 && status < 400) return "The model API redirected the request.";
  if (status === 401 || status === 403) return "The model API refused the key.";
  if (status === 404) return "The model or API address was not found.";
  if (status === 429) return "The model API rate limit was reached.";
  return `The model API returned HTTP ${status}.`;
}

function request(
  endpoint: Endpoint,
  key: string | undefined,
  path: string,
  signal: AbortSignal,
  body?: string,
): Promise<unknown> {
  const anthropic = endpoint.kind === "anthropic";
  if (anthropic && !key) throw failure("Anthropic needs a key.");
  const url = new URL(endpoint.address.replace(/\/+$/, "") + path);
  return new Promise((resolve, reject) => {
    const send = url.protocol === "https:" ? https : http;
    const failed = () =>
      reject(
        failure(
          signal.aborted
            ? "The model API request timed out or was cancelled."
            : "Could not reach the model API.",
        ),
      );
    const req = send(
      url,
      {
        method: body ? "POST" : "GET",
        signal,
        agent: false,
        headers: {
          ...(body && { "content-type": "application/json" }),
          ...(anthropic && { "anthropic-version": "2023-06-01" }),
          ...(key && (anthropic ? { "x-api-key": key } : { authorization: `Bearer ${key}` })),
        },
      },
      (response) => {
        response.on("error", failed);
        const status = response.statusCode ?? 0;
        if (status < 200 || status >= 300) {
          reject(failure(statusMessage(status)));
          response.destroy();
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > 1024 * 1024) {
            reject(failure("The model API reply was too large."));
            response.destroy();
          } else chunks.push(chunk);
        });
        response.on("end", () => {
          try {
            const text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
            resolve(JSON.parse(text));
          } catch {
            reject(failure(malformed));
          }
        });
      },
    );
    req.on("error", failed);
    req.end(body);
  });
}

function matches(saved: TitleApi | null | undefined, endpoint: Endpoint) {
  return saved?.kind === endpoint.kind && saved.address === endpoint.address;
}

export class TitleService {
  readonly #access: CloudAccess;
  readonly #saved: () => TitleApi | null | undefined;
  constructor(
    folder: string,
    log: (line: string) => void,
    saved: () => TitleApi | null | undefined,
  ) {
    this.#access = new CloudAccess(join(folder, "title-api"), "title API", log);
    this.#saved = saved;
  }

  state() {
    const saved = this.#saved();
    const keySet = !!saved && !!this.#access.readKey("title-api");
    return { keySet, canWriteTitles: !!saved && (saved.kind === "openai" || keySet) };
  }

  get key(): string | undefined {
    return this.#access.readKey("title-api");
  }

  setKey(params: ParsedParams<"titleApi.setKey">) {
    if (!matches(this.#saved(), params))
      throw new MethodError(
        errorCode.invalidParams,
        "The key must name the saved model API kind and address.",
      );
    this.#access.setKey("title-api", params.key);
    return {};
  }

  removeKey() {
    this.#access.removeKey("title-api");
    return {};
  }

  async check(
    params: ParsedParams<"titleApi.check">,
    signal = AbortSignal.timeout(10000),
    send = request,
  ) {
    const saved = this.#saved();
    const endpoint = params.endpoint ?? saved;
    if (!endpoint) throw failure(missing);
    const useSaved = params.key === undefined && matches(saved, endpoint);
    if (params.model) {
      const key = useSaved ? this.key : (params.key ?? undefined);
      if (key && params.model.includes(key)) throw failure(malformed);
      const anthropic = endpoint.kind === "anthropic";
      const body = JSON.stringify({
        model: params.model,
        ...(anthropic && { max_tokens: 16 }),
        messages: [{ role: "user", content: "Reply with the single word Ready." }],
      });
      const result = await send(
        endpoint,
        key,
        anthropic ? "/messages" : "/chat/completions",
        signal,
        body,
      );
      const answer = anthropic
        ? message
            .safeParse(result)
            .data?.content.map((p) => p.text)
            .join("")
        : chat.safeParse(result).data?.choices[0]?.message.content;
      const reply = z.object({ model: titleModelSchema }).safeParse(result);
      if (!answer?.trim() || !reply.success) throw failure(malformed);
      const respondingModel = reply.data.model;
      if (key && (answer.includes(key) || respondingModel.includes(key))) throw failure(malformed);
      return { models: [], respondingModel };
    }
    const models: string[] = [];
    const cursors = new Set<string>();
    let path = "/models";
    for (let i = 0; i < 50; i++) {
      if (useSaved && !matches(this.#saved(), endpoint))
        throw failure("The model API connection changed.");
      const key = useSaved ? this.#access.readKey("title-api") : (params.key ?? undefined);
      const result = page.safeParse(await send(endpoint, key, path, signal));
      if (!result.success) throw failure(malformed);
      const { data, has_more, last_id } = result.data;
      for (const { id } of data) {
        if (key && id.includes(key)) throw failure(malformed);
        models.push(id);
        if (models.length > 10000) throw failure("The model API listed too many models.");
      }
      if (!has_more) return { models };
      if (!last_id || cursors.has(last_id) || (key && last_id.includes(key)))
        throw failure(malformed);
      cursors.add(last_id);
      path = `/models?${endpoint.kind === "anthropic" ? "after_id" : "after"}=${encodeURIComponent(last_id)}`;
    }
    throw failure("The model API returned too many pages.");
  }

  /** `added` is the person's choice for a title, all the instructions for a branch, or extra rules for Git. */
  writer(operation: Operation, added: string, model?: string) {
    const saved = this.#saved();
    const instructions =
      operation === "title"
        ? titlePrompt(added)
        : operation === "cleanUp"
          ? added || cleanUp
          : withAdded(
              { branchName: "", pullRequestText: pullRequest, commitText }[operation],
              added,
            );
    const system = baseInstructions + "\n" + instructions;
    return async (text: string, signal: AbortSignal) => {
      if (!saved || !matches(this.#saved(), saved)) throw failure(missing);
      const key = this.#access.readKey("title-api");
      if (operation === "title" && key && added.includes(key))
        throw failure("These instructions cannot go to the title writer.");
      const user = { role: "user", content: shortTextPrompt(text) };
      const anthropic = saved.kind === "anthropic";
      const body = JSON.stringify({
        model: model ?? saved.model,
        ...(anthropic
          ? { system, messages: [user], max_tokens: anthropicLimits[operation] }
          : { messages: [{ role: "system", content: system }, user] }),
      });
      const result = await request(
        saved,
        key,
        anthropic ? "/messages" : "/chat/completions",
        signal,
        body,
      );
      const answer = anthropic
        ? message
            .safeParse(result)
            .data?.content.map((part) => part.text)
            .join("")
        : chat.safeParse(result).data?.choices[0]?.message.content;
      if (!answer?.trim() || (key && answer.includes(key))) throw failure(malformed);
      return answer;
    };
  }
}
