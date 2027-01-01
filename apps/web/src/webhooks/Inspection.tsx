import { webhookMethods, type Result, type Webhook } from "@whaleshark/protocol";
import { useEffect, useState } from "react";
import { useMinuteClock } from "../sessions";
import { SessionLink } from "../schedules";
import { Button } from "../ui/Button";
import { fieldLook } from "../ui/classes";
import { Input } from "../ui/Input";
import { Revealed } from "../ui/Revealed";
import { Summary } from "./Details";
import type { Webhooks } from "./source";

function Section({ title, text }: { title: string; text: string | null }) {
  return (
    <section className="min-w-0">
      <h3 className="mb-1 font-semibold">{title}</h3>
      {text === null ? (
        <p className="text-muted">
          Unavailable. This data was not retained or came from an older hub.
        </p>
      ) : (
        <pre className="rounded-card bg-fill p-3 font-code text-code whitespace-pre-wrap wrap-anywhere select-text">
          <Revealed text={text} />
        </pre>
      )}
    </section>
  );
}

export function Inspection({
  store,
  id,
  delivery,
  revision,
  enabled,
  back,
}: {
  store: Webhooks;
  id: string;
  delivery: string;
  revision: number;
  enabled: boolean;
  back: () => void;
}) {
  const now = useMinuteClock();
  const [detail, show] = useState<Result<"webhooks.delivery">>();
  const [failure, report] = useState<string>();
  const [attempt, retry] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    void store.delivery(id, delivery).then(
      (value) => {
        if (active) {
          show(value);
          report(undefined);
        }
      },
      (error: unknown) => {
        if (active) report(error instanceof Error ? error.message : "Could not read the delivery.");
      },
    );
    return () => {
      active = false;
    };
  }, [store, id, delivery, revision, attempt, enabled]);
  const item = detail?.delivery;
  return (
    <>
      <div>
        <Button onClick={back}>Back to deliveries</Button>
      </div>
      {failure && (
        <div role="alert">
          {failure} <Button onClick={() => retry((n) => n + 1)}>Retry</Button>
        </div>
      )}
      {!detail && !failure && enabled && <p role="status">Loading delivery…</p>}
      {detail && item && (
        <>
          <section className="wrap-anywhere">
            <Summary item={item} now={now} />
            {item.outcome === "started" ? (
              <SessionLink id={item.session} />
            ) : item.outcome === "waiting" ? (
              <p>Work has not started yet.</p>
            ) : (
              <p>No session started.</p>
            )}
          </section>
          {item.outcome === "started" && (
            <Section title="Message sent to the agent" text={detail.prompt} />
          )}
          <Section
            title="Request headers"
            text={
              detail.headers === null
                ? null
                : Object.entries(detail.headers)
                    .map(([key, value]) => key + ": " + value)
                    .join("\n") || "No event, delivery or timestamp headers."
            }
          />
          <Section title="Received body" text={detail.body} />
        </>
      )}
    </>
  );
}

export function Sample({
  store,
  hook,
  enabled,
}: {
  store: Webhooks;
  hook: Webhook;
  enabled: boolean;
}) {
  const [event, setEvent] = useState("");
  const [body, setBody] = useState("{}");
  const [busy, wait] = useState(false);
  const [result, show] = useState<Result<"webhooks.preview">>();
  const [failure, report] = useState<string>();
  function reset() {
    show(undefined);
    report(undefined);
  }
  async function run() {
    reset();
    const params = { id: hook.id, event: event || null, body };
    if (!webhookMethods["webhooks.preview"].params.safeParse(params).success)
      return report("Use an event of up to 256 characters and a body up to 256 KiB.");
    try {
      JSON.parse(body);
    } catch {
      return report("The body is not valid JSON.");
    }
    wait(true);
    try {
      show(await store.preview(params));
    } catch (error) {
      report(error instanceof Error ? error.message : "Could not try the sample.");
    } finally {
      wait(false);
    }
  }
  return (
    <>
      <p>No session will start. The sample stays out of delivery history.</p>
      <label>
        Event (optional)
        <Input
          value={event}
          disabled={busy}
          onChange={(e) => {
            reset();
            setEvent(e.target.value);
          }}
        />
      </label>
      <label>
        JSON body
        <textarea
          className={fieldLook + " min-h-36 w-full resize-y p-3 font-code"}
          value={body}
          disabled={busy}
          onChange={(e) => {
            reset();
            setBody(e.target.value);
          }}
        />
      </label>
      <div>
        <Button variant="primary" disabled={busy || !enabled} onClick={() => void run()}>
          Preview
        </Button>
      </div>
      {failure && <p role="alert">{failure}</p>}
      {result && (
        <>
          <p role="status" className="wrap-anywhere">
            {result.matches ? (
              result.group === null ? (
                "Matches. Would start immediately."
              ) : (
                <>
                  Matches. Would wait for the {hook.coalesce?.seconds}-second window for{" "}
                  <Revealed text={result.group} controls />.
                </>
              )
            ) : (
              <>
                Does not match. <Revealed text={result.reason ?? ""} controls />
              </>
            )}
          </p>
          {result.matches && <Section title="Proposed message" text={result.prompt} />}
        </>
      )}
    </>
  );
}
