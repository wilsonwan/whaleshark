import type { Webhook, WebhookDelivery } from "@whaleshark/protocol";
import { useMinuteClock } from "../sessions";
import { SessionLink, when } from "../schedules";
import { Button } from "../ui/Button";
import { CopyButton } from "../ui/Command";
import { Revealed } from "../ui/Revealed";

const outcomes: Record<WebhookDelivery["outcome"], string> = {
  waiting: "Waiting",
  superseded: "A newer update took its place",
  started: "Started",
  filtered: "Filtered out",
  "too-old": "Too old",
  seen: "Seen before",
  "over-limit": "Over the limit",
  "too-large": "Too large",
  failed: "Could not start",
  off: "Webhook off",
};

export function Setup({ hook, secret }: { hook: Webhook; secret?: string }) {
  return (
    <div className="flex flex-col gap-3 rounded-card bg-fill p-3.5 wrap-anywhere">
      {hook.address ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <code className="min-w-0 font-code text-code select-text">{hook.address}</code>
          <CopyButton key={hook.address} text={hook.address}>
            Copy address
          </CopyButton>
        </div>
      ) : (
        <p>Turn on receiving and this webhook, then finish setup on the hub to get an address.</p>
      )}
      {secret && (
        <>
          <p>Copy the secret now. You won’t see it again.</p>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <code className="font-code text-code select-text">{secret}</code>
            <CopyButton text={secret}>Copy secret</CopyButton>
          </div>
        </>
      )}
      <p className="text-small text-muted">
        {hook.sender === "github"
          ? "In GitHub, open the repository’s Settings → Webhooks → Add webhook. Paste the address in Payload URL, choose application/json, paste the secret, then select events and save. GitHub.com needs a public address."
          : "POST JSON with X-Webhook-Timestamp in Unix seconds. Set X-Webhook-Signature to sha256= followed by the hex HMAC-SHA256 of the timestamp, a dot and the raw body, using the secret. Send within five minutes. X-Webhook-Event and X-Webhook-Id are optional."}
      </p>
    </div>
  );
}

export function Summary({ item, now }: { item: WebhookDelivery; now: number }) {
  const tone =
    item.outcome === "failed"
      ? "text-error"
      : item.outcome === "waiting"
        ? "text-working"
        : item.outcome === "started"
          ? "text-primary"
          : "text-muted";
  return (
    <>
      <span className="block font-medium">
        <Revealed text={item.event ?? "No event name"} controls /> ·{" "}
        <span className={tone}>{outcomes[item.outcome]}</span>
      </span>
      <span className="block text-small text-muted">
        <time title={when(Math.min(now, item.at))}>
          {now - item.at < 60000 ? "Just received" : when(item.at)}
        </time>{" "}
        · {item.bytes.toLocaleString()} bytes
        {item.deliveryId && (
          <>
            {" "}
            · <Revealed text={item.deliveryId} controls />
          </>
        )}
      </span>
      {item.outcome === "waiting" && (
        <span className="block">Window closes {new Date(item.dueAt).toLocaleString()}</span>
      )}
      {(item.outcome === "failed" || item.outcome === "filtered") && item.reason && (
        <span className="block">
          <Revealed text={item.reason} controls />
        </span>
      )}
    </>
  );
}

export function Deliveries({
  inspect,
  hook,
  deliveries,
  again,
  busy,
}: {
  hook: Webhook;
  deliveries: WebhookDelivery[];
  inspect: ((id: string) => void) | undefined;
  again: (id: string) => void;
  busy: boolean;
}) {
  const now = useMinuteClock();
  return (
    <section aria-label="Deliveries" className="flex flex-col gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-heading font-semibold">Deliveries</h2>
        <span className="text-muted">
          {hook.wrongSignatures} wrong {hook.wrongSignatures === 1 ? "signature" : "signatures"}
        </span>
      </div>
      {!deliveries.length && <p className="text-muted">Nothing has arrived yet.</p>}
      {deliveries.map((item) => (
        <article
          key={item.id}
          className="flex flex-wrap items-center justify-between gap-2 border-t border-line py-3"
        >
          <div className="flex min-w-0 flex-1 flex-col items-start gap-1">
            {item.outcome === "started" && <SessionLink id={item.session} />}
            {inspect ? (
              <button
                type="button"
                className="w-full rounded-row p-1 text-left wrap-anywhere hover:bg-hover"
                onClick={() => inspect(item.id)}
              >
                <Summary item={item} now={now} />
              </button>
            ) : (
              <div>
                <Summary item={item} now={now} />
              </div>
            )}
          </div>
          {item.kept && item.outcome !== "waiting" && (
            <Button size="small" disabled={busy} onClick={() => again(item.id)}>
              Start again
            </Button>
          )}
        </article>
      ))}
    </section>
  );
}
