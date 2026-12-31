import {
  maxWebhooks,
  webhooksFeature,
  webhookDeliveriesFeature,
  type Webhook,
  type WebhookDelivery,
  type WebhookStatus,
  type GuestAudience,
} from "@whaleshark/protocol";
import { ChevronRight, Plus } from "lucide-react";
import { useState, useEffect, useLayoutEffect, useRef } from "react";
import { TooOld } from "../connection";
import { Outside } from "../guests";
import { showView, replaceView, type View } from "../history";
import { useMachineName } from "../machines";
import { FieldError } from "../schedules";
import { useConnection, useSource } from "../sessions";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Revealed } from "../ui/Revealed";
import { Switch } from "../ui/Switch";
import { Inspection, Sample } from "./Inspection";
import { Deliveries, Setup } from "./Details";
import { Editor } from "./Editor";
import type { Webhooks } from "./source";

type Place = Extract<View, { kind: "webhooks" }>;
type Action =
  | { kind: "edit"; original?: Webhook }
  | { kind: "inspect"; id: string; delivery: string }
  | { kind: "sample"; hook: Webhook }
  | { kind: "delete" | "rotate"; hook: Webhook }
  | { kind: "made"; webhook: Webhook; secret: string };
type Picture = {
  status: WebhookStatus;
  rows: Webhook[];
  deliveries: WebhookDelivery[];
  id: string | undefined;
};
function problem(error: unknown) {
  return error instanceof Error ? error.message : "Could not load webhooks.";
}

export function WebhooksView({ view }: { view: Place }) {
  const source = useSource();
  const { webhooks } = source;
  const connection = useConnection();
  const old =
    connection.source === "server" &&
    (connection.tooOld ||
      (connection.state.state === "connected" &&
        !connection.state.features.includes(webhooksFeature)));
  return (
    <section aria-label="Webhooks" className="min-h-0 flex-1 overflow-y-auto wrap-anywhere">
      <div className="mx-auto flex w-full max-w-200 flex-col gap-5 p-4">
        {old ? (
          <TooOld>This server is too old for webhooks. Update the server on the hub.</TooOld>
        ) : !webhooks ? (
          <div role="alert">
            Disconnected. <Button onClick={() => source.retryConnection()}>Retry</Button>
          </div>
        ) : (
          <Page
            view={view}
            store={webhooks}
            extended={
              connection.source !== "server" ||
              (connection.state.state === "connected" &&
                connection.state.features.includes(webhookDeliveriesFeature))
            }
            offline={connection.source === "server" && !connection.live}
          />
        )}
      </div>
    </section>
  );
}

function Page({
  view: { machine, id },
  store,
  extended,
  offline,
}: {
  view: Place;
  store: Webhooks;
  offline: boolean;
  extended: boolean;
}) {
  const source = useSource();
  const name = useMachineName(machine);
  const [picture, show] = useState<Picture>();
  const [revision, reload] = useState(0);
  const [error, report] = useState<string>();
  const [failed, fail] = useState<string>();
  const [action, open] = useState<Action>();
  const [busy, wait] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const list: Place = { kind: "webhooks", machine };
  useEffect(() => store.subscribe(() => reload((n) => n + 1)), [store]);
  useEffect(() => {
    if (offline) return;
    let active = true;
    async function load() {
      const status = await store.status();
      if (!active) return;
      const rows = status.closed ? [] : (await store.list()).webhooks;
      const deliveries =
        id && rows.some((row) => row.id === id) ? (await store.deliveries(id)).deliveries : [];
      if (active) {
        show({ status, rows, deliveries, id });
        fail(undefined);
      }
    }
    void load().catch((e: unknown) => {
      if (active) fail(problem(e));
    });
    return () => {
      active = false;
    };
  }, [store, id, revision, offline]);
  const loaded = picture !== undefined;
  useLayoutEffect(() => {
    title.current?.focus();
  }, [picture?.id, loaded]);
  function dialog(action: Action) {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    report(undefined);
    open(action);
  }
  function act(run: () => Promise<unknown>) {
    if (busy || offline) return;
    wait(true);
    report(undefined);
    void run()
      .catch((e: unknown) => report(problem(e)))
      .finally(() => {
        wait(false);
        store.refresh();
      });
  }
  const disconnected = (
    <div role="alert">
      Disconnected. <Button onClick={() => source.retryConnection()}>Retry</Button>
    </div>
  );
  if (offline && !picture) return disconnected;
  if (failed && (!picture || picture.id !== id))
    return (
      <div role="alert">
        {failed} <Button onClick={() => reload((n) => n + 1)}>Retry</Button>
      </div>
    );
  if (!picture || picture.id !== id) return <p role="status">Loading webhooks…</p>;
  const { status, rows, deliveries } = picture;
  const hook = rows.find((h) => h.id === id);
  const to = status.outside?.to ?? "here";
  const allow = (to: GuestAudience, name?: string) =>
    act(() => store.set({ on: true, to, ...(name && { name }) }));
  const toggle = (row: Webhook) => (
    <Switch
      aria-label={"Enable " + row.name}
      disabled={busy}
      checked={row.enabled}
      onCheckedChange={(enabled) =>
        act(() => store.update({ id: row.id, ifUpdatedAt: row.updatedAt, enabled }))
      }
    />
  );
  const back = <Button onClick={() => showView(list)}>All webhooks</Button>;
  const refresh = (
    <Button variant="quiet" onClick={() => reload((n) => n + 1)}>
      Refresh
    </Button>
  );
  return (
    <>
      {offline && !action && disconnected}
      {!action && <FieldError error={error} />}
      {failed && (
        <div role="alert">
          {failed} {refresh}
        </div>
      )}
      {status.closed ? (
        <p>{status.closed}</p>
      ) : id ? (
        hook ? (
          <>
            <div className="flex items-center justify-between">
              {back}
              {refresh}
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <h1
                ref={title}
                tabIndex={-1}
                className="outline-none min-w-0 flex-1 text-title font-semibold"
              >
                <Revealed text={hook.name} controls />
              </h1>
              {toggle(hook)}
              <Button onClick={() => dialog({ kind: "edit", original: hook })}>Edit</Button>
            </div>
            {!status.on && <p className="text-muted">Webhooks are off on the hub.</p>}
            <Setup hook={hook} />
            <div className="flex flex-wrap gap-2">
              {extended && (
                <Button disabled={busy} onClick={() => dialog({ kind: "sample", hook })}>
                  Try sample
                </Button>
              )}
              <Button disabled={busy} onClick={() => dialog({ kind: "rotate", hook })}>
                New secret
              </Button>
              <Button
                variant="quiet"
                disabled={busy}
                onClick={() => dialog({ kind: "delete", hook })}
              >
                Delete
              </Button>
            </div>
            <Deliveries
              hook={hook}
              deliveries={deliveries}
              inspect={
                extended
                  ? (delivery) => dialog({ kind: "inspect", id: hook.id, delivery })
                  : undefined
              }
              busy={busy || offline}
              again={(delivery) =>
                act(async () => {
                  const result = await store.again(hook.id, delivery);
                  if (result.delivery.outcome === "failed") report(result.delivery.reason);
                })
              }
            />
          </>
        ) : (
          <div>This webhook was deleted. {back}</div>
        )
      ) : (
        <>
          <div className="rounded-card bg-fill">
            <div className="flex items-center justify-between gap-4 p-3.5">
              <div>
                <h2 className="font-medium">Receive webhooks</h2>
                <p className="text-small text-muted">
                  Only the hub receives webhooks. It listens while at least one is on.
                </p>
              </div>
              <Switch
                aria-label="Receive webhooks"
                checked={status.on}
                disabled={busy}
                onCheckedChange={(on) => act(() => store.set({ on, to }))}
              />
            </div>
            {!status.on && status.outside?.is === "off" && status.outside.text && (
              <p className="px-3.5 pb-3.5 text-small text-muted">{status.outside.text}</p>
            )}
            {status.on && status.outside?.link && store.sampleSignIn && (
              <Button className="mx-3.5" onClick={() => act(store.sampleSignIn!)}>
                Simulate sign-in
              </Button>
            )}
            {status.on && status.outside && (
              <Outside
                webhooks
                name={name}
                outside={status.outside}
                letIn={allow}
                retry={() => allow(to)}
              />
            )}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h1 tabIndex={-1} ref={title} className="outline-none text-heading font-semibold">
              {rows.length ? "Webhooks on " + name : "No webhooks yet"}
            </h1>
            <Button
              variant="primary"
              icon={<Plus />}
              disabled={busy || rows.length >= maxWebhooks}
              onClick={() => dialog({ kind: "edit" })}
            >
              New webhook
            </Button>
          </div>
          {rows.length >= maxWebhooks && (
            <p>Delete a webhook to make room for another. The limit is {maxWebhooks}.</p>
          )}
          {!rows.length && (
            <p className="text-muted">Start a new session when an issue opens or a build fails.</p>
          )}
          <div className="divide-y divide-line">
            {rows.map((row) => (
              <div key={row.id} className="flex items-center gap-3 py-2">
                <button
                  type="button"
                  className="flex min-w-0 flex-1 items-center justify-between gap-2 rounded-row p-2 text-left hover:bg-hover"
                  onClick={() => showView({ ...list, id: row.id })}
                >
                  <span className="flex min-w-0 flex-col gap-1">
                    <span className="font-medium">
                      <Revealed text={row.name} controls />
                    </span>
                    <span className="text-small text-muted">
                      {row.sender === "github" ? "GitHub" : "Other"} · {row.perHour} runs an hour ·{" "}
                      {row.enabled ? "On" : "Off"}
                    </span>
                  </span>
                  <ChevronRight aria-hidden className="size-4 shrink-0 text-muted" />
                </button>
                {toggle(row)}
              </div>
            ))}
          </div>
        </>
      )}
      {action && (
        <Dialog
          key={action.kind}
          open
          size={
            action.kind === "edit" || action.kind === "sample" || action.kind === "inspect"
              ? "large"
              : "default"
          }
          title={
            action.kind === "inspect"
              ? "Delivery"
              : action.kind === "sample"
                ? "Try sample"
                : action.kind === "edit"
                  ? action.original
                    ? "Edit webhook"
                    : "New webhook"
                  : action.kind === "delete"
                    ? "Delete webhook?"
                    : action.kind === "rotate"
                      ? "Make a new secret?"
                      : "Connect your sender"
          }
          onOpenChange={(next) => {
            if (!next && !busy) {
              report(undefined);
              open(undefined);
            }
          }}
          finalFocus={() => (opener.current?.isConnected ? opener.current : title.current)}
        >
          {offline && disconnected}
          {!offline && !extended && (action.kind === "inspect" || action.kind === "sample") ? (
            <p role="alert">Update the hub to inspect deliveries and try samples.</p>
          ) : action.kind === "inspect" ? (
            <Inspection
              store={store}
              id={action.id}
              delivery={action.delivery}
              revision={revision}
              enabled={extended && !offline}
              back={() => open(undefined)}
            />
          ) : action.kind === "sample" ? (
            <Sample store={store} hook={hook ?? action.hook} enabled={extended && !offline} />
          ) : action.kind === "edit" ? (
            <Editor
              extended={extended}
              original={action.original}
              busy={busy || offline}
              save={(value) =>
                act(async () => {
                  if (action.original) {
                    await store.update({
                      ...value,
                      id: action.original.id,
                      ifUpdatedAt: action.original.updatedAt,
                    });
                    open(undefined);
                  } else open({ kind: "made", ...(await store.create(value)) });
                })
              }
            />
          ) : action.kind === "made" ? (
            <>
              <Setup hook={action.webhook} secret={action.secret} />
              <div className="flex justify-end">
                <Button variant="primary" onClick={() => open(undefined)}>
                  Done
                </Button>
              </div>
            </>
          ) : (
            <>
              <p>
                {action.kind === "delete"
                  ? "This removes the webhook and its deliveries."
                  : "The old secret stops working immediately. Update the sender with the new one."}
              </p>
              <div className="flex justify-end gap-2">
                <Button disabled={busy} onClick={() => open(undefined)}>
                  Cancel
                </Button>
                <Button
                  disabled={busy || offline}
                  variant="danger"
                  onClick={() =>
                    act(async () => {
                      if (action.kind === "rotate")
                        open({ kind: "made", ...(await store.newSecret(action.hook.id)) });
                      else {
                        await store.remove(action.hook.id);
                        open(undefined);
                        replaceView(list);
                      }
                    })
                  }
                >
                  {action.kind === "delete" ? "Delete" : "Replace secret"}
                </Button>
              </div>
            </>
          )}
          <FieldError error={error} />
        </Dialog>
      )}
    </>
  );
}
