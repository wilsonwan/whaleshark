import { lazy } from "react";

export const WebhooksView = lazy(async () => ({
  default: (await import("./WebhooksView")).WebhooksView,
}));
export { mockWebhooks } from "./mock-source";
export { serverWebhooks, type Webhooks } from "./source";
