import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { appCsp, appUri, type ParsedParams, type Result } from "@whaleshark/protocol";
import { z } from "zod";
import { maxBodyBytes, maxPayload } from "../tools/relay-buffers.ts";
import { appListing, type AppListing } from "../hub/mcp-requests.ts";
import { appReply, McpSession } from "../hub/mcp-session.ts";
import type { RelayLink } from "../tools/relay-link.ts";

type Fields = Record<string, unknown>;
const mime = "text/html;profile=mcp-app";
const ui = z.object({
  resourceUri: appUri.optional().catch(undefined),
  visibility: z.array(z.enum(["model", "app"])).optional(),
});
const metadata = z.object({
  ui: ui.optional(),
  "ui/resourceUri": appUri.optional().catch(undefined),
});
const resource = z.object({
  uri: appUri,
  mimeType: z.literal(mime),
  text: z.string().optional(),
  blob: z.base64().optional(),
  _meta: z.object({ ui: z.object({ csp: appCsp.optional() }).optional() }).optional(),
});
type Tool = { listing?: AppListing; uri?: string; readOnly: boolean; app: boolean; model: boolean };
type Capture = {
  link: WeakRef<RelayLink>;
  uri?: string;
  connection?: string;
  name: string;
  input: Fields;
  result: Fields;
  ambiguous?: boolean;
};
type View = Capture & {
  uri: string;
  session: string;
  approvedConnection?: string;
  page?: Result<"mcp.app">;
  questions?: Map<string, { details: string; connection?: string }>;
};
const limit = 512 * 1024;

export function advertise(text: string) {
  const request = JSON.parse(text) as { params: { capabilities: { extensions?: Fields } } };
  const capabilities = request.params.capabilities;
  capabilities.extensions = {
    ...capabilities.extensions,
    "io.modelcontextprotocol/ui": { mimeTypes: [mime] },
  };
  return JSON.stringify(request);
}

export class McpApps {
  readonly #pending: Capture[] = [];
  readonly #tools = new WeakMap<RelayLink, Map<string, Tool>>();
  readonly #views = new Map<string, View>();

  forgetTools(link: RelayLink) {
    this.#tools.delete(link);
  }
  list(link: RelayLink, result: Fields, current: boolean) {
    const listing = link.hub ? appListing.safeParse(result.appListing).data : undefined;
    if (link.hub && !listing) return false;
    let tools = this.#tools.get(link);
    if (current && !tools) {
      tools = new Map();
      this.#tools.set(link, tools);
    }
    if (listing) delete result.appListing;
    const listed = result.tools as { name: string; _meta?: Fields; annotations?: Fields }[];
    result.tools = listed.filter(({ name, _meta, annotations }) => {
      const meta = metadata.safeParse(_meta ?? {}).data;
      const visibility = meta?.ui?.visibility ?? ["model", "app"];
      const model = visibility.includes("model");
      if (current && tools && (tools.size < 2048 || tools.has(name)))
        tools.set(name, {
          listing,
          uri: meta?.ui?.resourceUri ?? meta?.["ui/resourceUri"],
          app: !!meta && visibility.includes("app"),
          model,
          readOnly: annotations?.readOnlyHint === true,
        });
      return model;
    });
    return !!listing || listed.length !== (result.tools as unknown[]).length;
  }

  capture(link: RelayLink, text: string) {
    const { name, arguments: input = {} } = (
      JSON.parse(text) as { params: { name: string; arguments?: Fields } }
    ).params;
    const tool = this.#tools.get(link)?.get(name);
    if (Buffer.byteLength(text) > maxBodyBytes) return;
    const uri = tool?.model ? tool.uri : undefined;
    return (result: Fields) => {
      if (!Array.isArray(result.content)) return;
      if (this.#pending.length >= 32) this.#pending.shift();
      this.#pending.push({
        name,
        uri,
        connection: tool?.listing?.connection,
        link: new WeakRef(link),
        input,
        result,
      });
    };
  }

  match(session: string, links: Iterable<RelayLink>, name: string, input: unknown, result: Fields) {
    const active = new Set(links);
    const found = this.#pending.filter(
      (view) =>
        view.name === name &&
        active.has(view.link.deref()!) &&
        isDeepStrictEqual(view.input, input ?? {}) &&
        isDeepStrictEqual(view.result.content, result.content) &&
        isDeepStrictEqual(view.result.structuredContent ?? null, result.structuredContent ?? null),
    );
    const [view, ...others] = found;
    if (!view) return;
    this.#pending.splice(this.#pending.indexOf(view), 1);
    for (const other of others) other.ambiguous = true;
    if (view.ambiguous || others.length || !view.uri) return;
    const id = randomUUID();
    if (this.#views.size >= 32) this.#views.delete(this.#views.keys().next().value!);
    this.#views.set(id, { ...view, uri: view.uri, session });
    return id;
  }

  async request({ session, app, call }: ParsedParams<"mcp.app">): Promise<Result<"mcp.app">> {
    const view = this.#views.get(app);
    if (!view) return { gone: true };
    if (view.session !== session) return {};
    if (!call && view.page) return view.page;
    const link = view.link.deref();
    if (!link || link.closed) return call ? {} : { gone: true };
    const client = new McpSession(link, "attached");
    if (call) {
      if (!view.page) return {};
      const details = JSON.stringify([call.name, call.arguments]);
      if (Buffer.byteLength(details) > 65536) return {};
      const pending = call.approval ? view.questions?.get(call.approval) : undefined;
      if (call.approval) {
        view.questions?.delete(call.approval);
        if (pending?.details !== details) return {};
      }
      const needsApproval = (tool: Tool) => {
        const connection = tool.listing?.connection;
        if (pending) return pending.connection !== connection;
        return (
          !tool.readOnly ||
          (connection !== view.connection && connection !== view.approvedConnection)
        );
      };
      let tool = this.#tools.get(link)?.get(call.name);
      for (let attempt = 0; attempt < 2; attempt++) {
        if (!tool || (link.hub && (!tool.app || needsApproval(tool)))) {
          const listed = await client.tools(AbortSignal.timeout(10000), maxPayload);
          if ("failure" in listed) return {};
          tool = this.#tools.get(link)?.get(call.name);
        }
        if (!tool?.app || (link.hub && !tool.listing)) return {};
        const connection = tool.listing?.connection;
        if (needsApproval(tool)) {
          const questions = (view.questions ??= new Map());
          if (questions.size >= 16) questions.delete(questions.keys().next().value!);
          const confirm = randomUUID();
          questions.set(confirm, { details, connection });
          return { confirm };
        }
        const reply = appReply(link, await client.appCall(call.name, call.arguments, tool.listing));
        if ("failure" in reply) return {};
        if (link.hub && reply.result.refreshTools === true && !reply.result.content) {
          tool = undefined;
          continue;
        }
        if (pending && connection) view.approvedConnection = connection;
        return reply;
      }
      return {};
    }
    const reply = await client.readApp(view.uri, AbortSignal.timeout(10000));
    if ("failure" in reply) return view.page ?? (link.closed ? { gone: true } : {});
    const data = z.tuple([resource]).safeParse(reply.result.contents).data?.[0];
    if (!data || data.uri !== view.uri || (data.text === undefined) === (data.blob === undefined))
      return {};
    const html = data.text ?? (data.blob && Buffer.from(data.blob, "base64").toString());
    if (!html || Buffer.byteLength(html) > limit) return {};
    view.page = { html, csp: data._meta?.ui?.csp, input: view.input, result: view.result };
    return view.page;
  }
}
