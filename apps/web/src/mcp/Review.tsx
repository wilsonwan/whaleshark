import type { McpDefinition } from "@whaleshark/protocol";
import { Revealed } from "../ui/Revealed";
import { origin } from "./definition";

export function Text({ value }: { value: string }) {
  return (
    <bdi className="font-code whitespace-pre-wrap wrap-anywhere">
      <Revealed controls ignorables text={value} />
    </bdi>
  );
}

export function Review({ value }: { value: McpDefinition }) {
  const { name, enabled, transport: t } = value;
  const command = t.kind === "command";
  const secrets = command ? t.secretEnv : t.secretHeaders;
  return (
    <div className="flex flex-col gap-1 rounded-md border border-line bg-surface p-3 text-small wrap-anywhere">
      <strong>
        {name} · Default {enabled ? "On" : "Off"}
      </strong>
      {command ? (
        <>
          <p>
            Command <Text value={t.command} />
          </p>
          {t.args.map((arg, i) => (
            <p key={i}>
              Argument {i + 1} <Text value={arg} />
            </p>
          ))}
          <p>
            Whaleshark may run this program as you in each session’s folder in trusted projects.
          </p>
        </>
      ) : (
        <>
          <p>
            URL <Text value={t.url} />
          </p>
          <p>
            Origin <Text value={origin(t.url)} />
          </p>
          <p>
            {t.auth === "oauth" ? "OAuth" : "No OAuth"}
            {t.clientId && (
              <>
                {" "}
                · Client ID <Text value={t.clientId} />
              </>
            )}
          </p>
          <p>
            Whaleshark may send data to this HTTP destination. HTTP servers have no extra project
            trust check.
          </p>
        </>
      )}
      {Object.entries(command ? t.env : t.headers).map(([key, value]) => (
        <p key={key}>
          <Text value={key} /> = <Text value={value} />
        </p>
      ))}
      <p>Credentials received · {secrets.length ? secrets.join(", ") : "None"}</p>
      {!command && t.auth === "oauth" && (
        <p>OAuth access token{t.clientId ? " · Optional clientSecret for sign-in" : ""}</p>
      )}
    </div>
  );
}

export const headerRules =
  "Use printable ASCII header values without leading or trailing spaces. The relay controls Host, Connection, Content-Length, Transfer-Encoding, TE, Trailer, Upgrade, Expect, Keep-Alive, Proxy-Connection, Proxy-Authorization, Forwarded, X-Forwarded-*, Origin, Last-Event-ID, MCP-Session-ID, MCP-Protocol-Version, Content-Encoding, X-HTTP-Method-Override and X-Method-Override. It supplies Accept, Content-Type and Accept-Encoding itself. Other values for these headers may be ignored or prevent relay.";
