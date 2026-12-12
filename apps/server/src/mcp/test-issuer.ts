import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, request, type IncomingMessage, type ServerResponse } from "node:http";
import type { RequestOptions } from "node:https";
import type { AddressInfo } from "node:net";
import { httpDocs } from "./http-docs.ts";

export const resource = "https://docs.example/mcp/";
export const issuer = "https://issuer.example/team";
export const redirect = "http://127.0.0.1:54321/mcp/callback";
export const metadata = "/.well-known/oauth-protected-resource";
export const providerPath = "/.well-known/oauth-authorization-server/team";
export const publicAddress = { address: "8.8.8.8", family: 4 };

export async function testIssuer() {
  const docs = await httpDocs();
  const seen: { path: string; body: string; headers: IncomingMessage["headers"] }[] = [];
  const calls: RequestOptions[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (part) => {
      body += part;
    });
    req.on("end", () => {
      const path = req.url!;
      seen.push({ path, body, headers: req.headers });
      fixture.handle(path, res);
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const fixture = {
    docs,
    seen,
    calls,
    challenge:
      'Basic realm="not, here", Bearer resource_metadata="https://docs.example/info", scope="docs:read"',
    resource: {
      resource,
      authorization_servers: [issuer, "https://other.example"],
      scopes_supported: ["read", "write"],
    } as Record<string, unknown>,
    provider: {
      issuer,
      authorization_endpoint: issuer + "/authorize",
      token_endpoint: issuer + "/token",
      registration_endpoint: issuer + "/register",
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none", "client_secret_post"],
    } as Record<string, unknown>,
    registration: {
      client_id: "registered",
      redirect_uris: [redirect],
      client_secret: randomUUID(),
      token_endpoint_auth_method: "client_secret_post",
    } as Record<string, unknown>,
    tokens: {
      access_token: randomUUID(),
      refresh_token: randomUUID(),
      token_type: "Bearer",
      expires_in: 120,
    } as Record<string, unknown>,
    handle(this: void, path: string, res: ServerResponse) {
      if (path === "/mcp/") {
        if (fixture.challenge) res.setHeader("WWW-Authenticate", fixture.challenge);
        res.writeHead(401).flushHeaders();
        return;
      }
      const body =
        path === "/info"
          ? fixture.resource
          : path === providerPath
            ? fixture.provider
            : path === "/team/register"
              ? fixture.registration
              : path === "/team/token"
                ? fixture.tokens
                : undefined;
      res
        .writeHead(body ? 200 : 404, { "Content-Type": "application/json" })
        .end(JSON.stringify(body));
    },
    send(options: RequestOptions, accept: (res: IncomingMessage) => void) {
      calls.push(options);
      const mcp =
        options.path === "/mcp/" && !!(options.headers as Record<string, string>).authorization;
      return request(
        {
          ...options,
          hostname: "127.0.0.1",
          port: mcp ? new URL(docs.url).port : (server.address() as AddressInfo).port,
        },
        accept,
      );
    },
    async close() {
      const closed = once(server, "close");
      server.close();
      server.closeAllConnections();
      await closed;
      await docs.close();
    },
  };
  return fixture;
}
