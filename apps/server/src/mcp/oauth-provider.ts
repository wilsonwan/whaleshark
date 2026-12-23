import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import {
  errorCode,
  mcpClientIdSchema,
  mcpEndpointSchema,
  mcpMethods,
  mcpSecretSchema,
} from "@whaleshark/protocol";
import { MethodError } from "../method-error.ts";
import type { Http, OAuthHttp, OAuthOperation } from "./http.ts";
import {
  authSchema,
  bearerSchema,
  issuerSchema,
  parseObject,
  type Binding,
  type Client,
  type Tokens,
} from "./oauth-data.ts";

const scopes = z.array(z.string().regex(/^[\x21\x23-\x5B\x5D-\x7E]+$/u));
const strings = z.array(z.string());
const resourceSchema = z.object({
  resource: mcpEndpointSchema,
  authorization_servers: strings.min(1),
  scopes_supported: scopes.optional(),
});
const providerSchema = z.object({
  issuer: issuerSchema,
  authorization_endpoint: mcpEndpointSchema,
  token_endpoint: mcpEndpointSchema,
  registration_endpoint: mcpEndpointSchema.optional(),
  code_challenge_methods_supported: strings,
  token_endpoint_auth_methods_supported: strings.optional(),
  response_types_supported: strings.optional(),
  grant_types_supported: strings.optional(),
  authorization_response_iss_parameter_supported: z.boolean().catch(false),
});
const registrationSchema = z.object({
  client_id: mcpClientIdSchema,
  client_secret: mcpSecretSchema.optional(),
  redirect_uris: z.tuple([z.string()]),
  token_endpoint_auth_method: authSchema.optional(),
});
const tokenSchema = z.object({
  token_type: z.string().regex(/^Bearer$/i),
  access_token: bearerSchema,
  refresh_token: mcpSecretSchema.optional(),
  expires_in: z.int().positive().optional(),
});

function challenge(headers: string[] = []) {
  let bearer = false;
  let seen = false;
  const params = new Map<string, string>();
  for (const header of headers) {
    bearer = false;
    const parts = /(?:[^",]|"(?:[^"\\]|\\.)*")+/gy;
    while (parts.lastIndex < header.length) {
      const part = parts.exec(header)?.[0]?.trim();
      if (!part) throw new Error();
      if (parts.lastIndex < header.length && header[parts.lastIndex++] !== ",") throw new Error();
      const scheme = /^([^\s=]+)(?:\s+(?!\s*=)|$)/u.exec(part);
      if (scheme) {
        bearer = scheme[1]!.toLowerCase() === "bearer";
        if (bearer && seen) throw new Error();
        if (bearer) seen = true;
      }
      if (!bearer) continue;
      const field = part.slice(scheme?.[0].length ?? 0);
      if (!field) continue;
      const pair = /^([\w-]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^\s"]+))$/u.exec(field);
      if (!pair) throw new Error();
      const key = pair[1]!.toLowerCase();
      if (params.has(key)) throw new Error();
      params.set(key, pair[2]?.replace(/\\(.)/gu, "$1") ?? pair[3]!);
    }
  }
  return params;
}

async function metadata(
  http: OAuthHttp,
  operation: OAuthOperation,
  candidates: [string, string][],
) {
  for (const [address, identity] of candidates) {
    const { body } = await http.fetch(address, operation);
    if (body !== undefined) return { data: parseObject(body), identity };
  }
  throw new Error();
}

async function discover(http: OAuthHttp, url: URL, operation: OAuthOperation) {
  url.hash = "";
  const probe = await http.fetch(url.href, operation, "probe");
  const params = challenge(probe.challenge);
  const explicit = params.get("resource_metadata");
  const root = url.origin + "/.well-known/oauth-protected-resource";
  const paths: [string, string][] = [[root, url.origin]];
  if (url.pathname !== "/" || url.search)
    paths.unshift([root + url.pathname + url.search, url.href]);
  const found = await metadata(
    http,
    operation,
    explicit === undefined ? paths : [[explicit, url.href]],
  );
  const resource = resourceSchema.parse(found.data);
  if (resource.resource !== found.identity) throw new Error();
  const issuer = issuerSchema.parse(resource.authorization_servers[0]);
  const server = new URL(issuer);
  const path = server.pathname === "/" ? "" : server.pathname.replace(/\/$/u, "");
  const wellKnown = server.origin + "/.well-known/";
  const providers: [string, string][] = [
    [wellKnown + "oauth-authorization-server" + path, issuer],
    [wellKnown + "openid-configuration" + path, issuer],
  ];
  if (path) providers.push([server.origin + path + "/.well-known/openid-configuration", issuer]);
  const provider = providerSchema.parse((await metadata(http, operation, providers)).data);
  if (
    provider.issuer !== issuer ||
    !provider.code_challenge_methods_supported.includes("S256") ||
    (provider.response_types_supported && !provider.response_types_supported.includes("code")) ||
    (provider.grant_types_supported &&
      !provider.grant_types_supported.includes("authorization_code"))
  )
    throw new Error();
  const requested = scopes.parse(
    params.get("scope")?.split(" ") ?? resource.scopes_supported ?? [],
  );
  const scope = requested.join(" ");
  if (new Set(requested).size !== requested.length || Buffer.byteLength(scope) > 2048)
    throw new Error();
  return { provider, resource: resource.resource, scope };
}

const reserved = new Set([
  "client_id",
  "client_secret",
  "redirect_uri",
  "response_type",
  "code",
  "code_verifier",
  "code_challenge",
  "code_challenge_method",
  "state",
  "resource",
  "scope",
  "grant_type",
  "refresh_token",
  "access_token",
  "request",
  "request_uri",
  "response_mode",
]);
function endpoint(address: string) {
  const url = new URL(address);
  for (const key of url.searchParams.keys()) if (reserved.has(key.toLowerCase())) throw new Error();
  return url;
}

export async function authorize(
  http: OAuthHttp,
  operation: OAuthOperation,
  transport: Http,
  redirect: string,
  manual: { clientSecret?: string; binding?: Binding },
) {
  const { provider, resource, scope } = await discover(http, new URL(transport.url), operation);
  const issuer = provider.issuer;
  const tokenEndpoint = provider.token_endpoint;
  const url = endpoint(provider.authorization_endpoint);
  endpoint(tokenEndpoint);
  if (
    manual.binding &&
    (manual.binding.issuer !== issuer || manual.binding.tokenEndpoint !== tokenEndpoint)
  )
    throw new MethodError(
      errorCode.invalidParams,
      "The issuer or token endpoint changed. Enter the client secret again.",
    );
  await http.validate(issuer, operation);
  await http.validate(tokenEndpoint, operation);
  await http.validate(provider.authorization_endpoint, operation);
  const supported = provider.token_endpoint_auth_methods_supported;
  let clientId = transport.clientId;
  let clientSecret = manual.clientSecret;
  let auth: Client["auth"] =
    supported?.find(
      (method) => method === "client_secret_basic" || method === "client_secret_post",
    ) ?? "client_secret_basic";
  if (!clientId) {
    const registration = provider.registration_endpoint;
    if (!registration)
      throw new MethodError(
        errorCode.unsupported,
        "This server needs a client registered by hand. Add its client id in the server's settings.",
      );
    endpoint(registration);
    const requested = !supported || supported.includes("none") ? "none" : auth;
    if (supported && !supported.includes(requested)) throw new Error();
    const { body } = await http.fetch(registration, operation, {
      type: "application/json",
      body: JSON.stringify({
        client_name: "Whaleshark",
        redirect_uris: [redirect],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: requested,
      }),
    });
    const registered = registrationSchema.parse(parseObject(body!));
    if (registered.redirect_uris[0] !== redirect) throw new Error();
    clientId = registered.client_id;
    clientSecret = registered.client_secret;
    if (
      registered.token_endpoint_auth_method &&
      (registered.token_endpoint_auth_method === "none") === !!clientSecret
    )
      throw new Error();
    if (registered.token_endpoint_auth_method) auth = registered.token_endpoint_auth_method;
  }
  if (!clientSecret) auth = "none";
  if ((supported && !supported.includes(auth)) || (auth === "none" && clientSecret))
    throw new Error();
  if (clientSecret && clientSecret === clientId) throw new Error();
  const client: Client = {
    issuer,
    tokenEndpoint,
    resource,
    clientId,
    clientSecret,
    dynamic: !transport.clientId,
    auth,
  };
  const verifier = randomBytes(32).toString("base64url");
  const state = randomBytes(32).toString("base64url");
  for (const [key, value] of Object.entries({
    response_type: "code",
    client_id: clientId,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    state,
    resource,
    redirect_uri: redirect,
    ...(scope && { scope }),
  }))
    url.searchParams.append(key, value);
  const result = mcpMethods["mcp.signInStart"].result.parse({
    authorizationUrl: url.href,
    issuer,
    tokenEndpoint,
    confirmClientSecret: !!manual.clientSecret && !manual.binding,
    issuerExpected: provider.authorization_response_iss_parameter_supported,
  });
  return { client, verifier, state, redirect, result };
}

function encoded(value: string) {
  return new URLSearchParams({ x: value }).toString().slice(2);
}

export async function exchange(
  http: OAuthHttp,
  operation: OAuthOperation,
  client: Client,
  grant: { code: string; redirect: string; verifier: string } | { refreshToken: string },
  now: () => number,
): Promise<Tokens> {
  const params = new URLSearchParams(
    "code" in grant
      ? {
          grant_type: "authorization_code",
          code: grant.code,
          redirect_uri: grant.redirect,
          code_verifier: grant.verifier,
        }
      : { grant_type: "refresh_token", refresh_token: grant.refreshToken },
  );
  params.set("resource", client.resource);
  let authorization: string | undefined;
  if (client.auth === "client_secret_basic") {
    authorization =
      "Basic " +
      Buffer.from(encoded(client.clientId) + ":" + encoded(client.clientSecret!)).toString(
        "base64",
      );
  } else {
    params.set("client_id", client.clientId);
    if (client.auth === "client_secret_post") params.set("client_secret", client.clientSecret!);
  }
  endpoint(client.tokenEndpoint);
  const { body } = await http.fetch(client.tokenEndpoint, operation, {
    body: params.toString(),
    type: "application/x-www-form-urlencoded",
    authorization,
  });
  const tokens = tokenSchema.parse(parseObject(body!));
  const expires = tokens.expires_in === undefined ? null : now() + tokens.expires_in * 1000;
  if (expires !== null && !Number.isSafeInteger(expires)) throw new Error();
  return {
    access: tokens.access_token,
    refreshToken:
      tokens.refresh_token ?? ("refreshToken" in grant ? grant.refreshToken : undefined),
    expires,
  };
}
