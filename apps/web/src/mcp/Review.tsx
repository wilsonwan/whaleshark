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

export function Review({
  value,
  hub,
  startup,
}: {
  value: McpDefinition;
  hub?: string;
  startup?: boolean;
}) {
  const { name, enabled, transport: t } = value;
  const command = t.kind === "command";
  const secrets = command ? t.secretEnv : t.secretHeaders;
  return (
    <div className="flex flex-col gap-1 rounded-row bg-fill p-3 text-small wrap-anywhere">
      <strong>
        {name} · {enabled ? "Offered to every session" : "Off until you turn it on"}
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
          {startup && (
            <p>
              {t.startWithSession
                ? "Starts with every session that gets this server."
                : "Starts when an agent uses a tool."}
            </p>
          )}
          <p>
            {hub === undefined
              ? "Agents can run this program as you, in the folders you trust."
              : `Agents can run this program as you on ${hub}, outside your folders.`}
          </p>
        </>
      ) : (
        <>
          <p>
            Address <Text value={t.url} />
          </p>
          <p>
            Server <Text value={origin(t.url)} />
          </p>
          <p>
            {t.auth === "oauth" ? "With a sign-in (OAuth)" : "Without a sign-in"}
            {t.clientId && (
              <>
                {" "}
                · Client ID <Text value={t.clientId} />
              </>
            )}
          </p>
          <p>Agents can send data to this address, also in folders you do not trust.</p>
        </>
      )}
      {Object.entries(command ? t.env : t.headers).map(([key, value]) => (
        <p key={key}>
          <Text value={key} /> = <Text value={value} />
        </p>
      ))}
      {secrets.length > 0 && <p>Gets the keys {secrets.join(", ")}</p>}
      {!command && t.auth === "oauth" && (
        <p>Gets your sign-in{t.clientId ? ", with clientSecret if you set it" : ""}</p>
      )}
    </div>
  );
}

export const headerRules =
  "Header values are plain characters without spaces around them. Whaleshark sets Host, Connection, Content-Length, Transfer-Encoding, TE, Trailer, Upgrade, Expect, Keep-Alive, Proxy-Connection, Proxy-Authorization, Forwarded, X-Forwarded-*, Origin, Last-Event-ID, MCP-Session-ID, MCP-Protocol-Version, Content-Encoding, X-HTTP-Method-Override and X-Method-Override. It also sets Accept, Content-Type and Accept-Encoding. A server with other values for these may not work.";
