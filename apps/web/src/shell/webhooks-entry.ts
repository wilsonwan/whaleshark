import { webhooksFeature } from "@whaleshark/protocol";
import { useEffect, useState } from "react";
import type { View } from "../history";
import { hasFeature, ready, useMachineStores, type SessionSource } from "../sessions";
import type { Webhooks } from "../webhooks";

const known = new WeakMap<
  Webhooks,
  { connection: number | null; revision: number; visible: Promise<boolean> }
>();

function visible(source: SessionSource) {
  const store = source.webhooks!;
  const state = source.getConnection();
  if (!ready(state) || !hasFeature(state, webhooksFeature)) {
    known.delete(store);
    return Promise.resolve(false);
  }
  const connection =
    state.source === "server" && state.state.state === "connected" ? state.state.connection : null;
  const revision = store.revision();
  const previous = known.get(store);
  if (previous?.connection === connection && previous.revision === revision)
    return previous.visible;
  const result = store
    .status()
    .then(async (status) => {
      const now = source.getConnection();
      if (!ready(now) || !hasFeature(now, webhooksFeature)) return false;
      return status.on || (!status.closed && (await store.list()).webhooks.length > 0);
    })
    .catch(() => false);
  known.set(store, { connection, revision, visible: result });
  return result;
}

export function useWebhooksEntry(view: View) {
  const sources = useMachineStores((source) => (source.webhooks ? source : undefined));
  const [shown, set] = useState(false);
  const open = view.kind === "webhooks";
  useEffect(() => {
    if (open) return;
    const active = new Set<SessionSource>();
    set(false);
    const stops = sources.map(({ store: source }) => {
      let current: Promise<boolean> | undefined;
      function check() {
        const result = visible(source);
        if (current === result) return;
        current = result;
        void result.then((show) => {
          if (current !== result) return;
          if (show) active.add(source);
          else active.delete(source);
          set(active.size > 0);
        });
      }
      const stop = source.subscribeConnection(check);
      const off = source.webhooks!.subscribe(check);
      check();
      return () => {
        current = undefined;
        stop();
        off();
      };
    });
    return () => {
      for (const stop of stops) stop();
    };
  }, [sources, open]);
  return open || shown;
}
