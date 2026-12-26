import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  errorCode,
  matchesWebhook,
  maxWebhookBodyBytes,
  maxWebhookKeptBytes,
  maxWebhooks,
  webhookSchema,
  webhookMethods,
  webhookIdSchema,
  type Webhook,
  type WebhookDelivery,
  type WebhookStatus,
} from "@whaleshark/protocol";
import { requireDurableWrite } from "../full-disk.ts";
import { parseExactly } from "../hub/exact-json.ts";
import { Secrets } from "../mcp/secrets.ts";
import { MethodError } from "../method-error.ts";
import type { Handlers, ServerParts } from "../methods.ts";
import { newId } from "../schedules/store.ts";
import { inTransaction } from "../session-store.ts";
import { activeSender } from "../sessions.ts";
import { prompt, verify } from "./input.ts";
import { Runs, type RunOptions } from "./runs.ts";
import { Store, type Receipt, type Switch } from "./store.ts";

export interface Incoming {
  hook: string;
  headers: Readonly<Record<string, string | undefined>>;
  body: Uint8Array;
  /** Unix milliseconds at receipt. */
  at: number;
}

export interface Way {
  start(setting: Switch, changed: () => void): void;
  stop(): void;
  state(setting: Switch): Omit<WebhookStatus, "on"> & { origin?: string };
}

const unfinished: Way = {
  start() {},
  stop() {},
  state: () => ({ closed: "The way in for webhooks is not built yet." }),
};

interface Options extends RunOptions, Pick<ServerParts, "dataDir" | "uid" | "directory"> {
  isHub: () => boolean;
  checkFolder: (project: string) => Promise<unknown>;
  way?: Way;
  openChanged?: (open: boolean) => void;
}
const hubOnly = "Only the hub receives webhooks.";
const conflict = () => new MethodError(errorCode.conflict, "The webhook changed. Read it again.");

export class Webhooks {
  #options: Options;
  #store: Store;
  #runs: Runs;
  #secrets: Secrets;
  #way: Way;
  #open = false;
  #revision = 0;
  #stopped = false;
  #timer: NodeJS.Timeout;
  #projects = new Set<string>();

  constructor(options: Options) {
    this.#options = options;
    this.#way = options.way ?? unfinished;
    this.#store = new Store(options.db);
    this.#secrets = new Secrets(options.dataDir, options.uid, options.log, {
      root: ["webhooks", "secrets"],
      refusal: "Cannot use the private webhook secret file.",
    });
    this.#runs = new Runs(
      options,
      this.#store,
      (id) => (this.open() ? this.#enabled(id) : undefined),
      () => this.#publish(),
    );
    this.#timer = setInterval(() => {
      try {
        this.#prune();
      } catch {
        options.log("Could not prune webhook deliveries.");
      }
    }, 3600_000).unref();
    this.#prune();
    this.#useHub();
    if (this.#store.next()) this.#runs.wake();
  }
  async stop() {
    if (this.#stopped) return;
    this.#stopped = true;
    clearInterval(this.#timer);
    if (this.#open) {
      this.#open = false;
      this.#way.stop();
      this.#options.openChanged?.(false);
    }
    await this.#runs.stop();
  }
  open() {
    return this.#open && this.#options.isHub() && !this.#stopped;
  }
  hubChanged() {
    this.#useHub();
    if (!this.#revision) this.#publish();
  }
  #useHub() {
    if (!this.#options.isHub() && this.#store.setting().on) this.#switch({ on: false, to: "here" });
    this.#refresh();
  }
  #switch(setting: Switch) {
    inTransaction(this.#options.db, () => {
      this.#store.set(setting);
      if (!setting.on) this.#store.cancel();
    });
  }
  removed(project: string) {
    if (this.#projects.has(project)) this.#refresh();
  }
  #publish() {
    this.#options.directory.put({
      kind: "webhooks",
      id: "machine",
      data: { revision: ++this.#revision },
    });
  }
  #prune() {
    if (this.#store.prune(this.#options.now())) this.#publish();
  }
  #refresh(restart = false) {
    this.#store.removeForgotten();
    this.#runs.cancelMissing();
    const hooks = this.#store.list();
    this.#projects = new Set(hooks.map((h) => h.project));
    this.#secrets.retain(
      new Map(hooks.map((h) => [h.id, new Set(["hook-key"])])),
      (name) => webhookIdSchema.safeParse(name).success,
    );
    const setting = this.#store.setting();
    const open =
      !this.#stopped && this.#options.isHub() && setting.on && hooks.some((h) => h.enabled);
    const changed = open !== this.#open;
    const previous = this.#open;
    this.#open = open;
    if (changed || restart) {
      if (previous) this.#way.stop();
      if (open) this.#way.start(setting, () => this.#publish());
      if (changed) this.#options.openChanged?.(open);
    }
    if (hooks.length || this.#revision || restart || changed) this.#publish();
  }
  #status(setting = this.#store.setting()): WebhookStatus {
    if (!this.#options.isHub()) return { on: false, closed: hubOnly };
    const { closed, outside } = this.#way.state(setting);
    return { on: setting.on, ...(closed && { closed }), ...(outside && { outside }) };
  }
  #person(params: object, write = true) {
    if (activeSender(params))
      throw new MethodError(errorCode.notAllowed, "Only a person can manage webhooks.");
    if (!this.#options.isHub() || this.#stopped)
      throw new MethodError(errorCode.notAllowed, hubOnly);
    if (write) requireDurableWrite(this.#options.db);
  }
  #public(h: Webhook) {
    const { origin } = this.#way.state(this.#store.setting());
    return { ...h, address: origin ? origin + "/hook/" + h.id : null };
  }
  #enabled(id: string) {
    const hook = this.#store.find(id);
    return hook?.enabled ? hook : undefined;
  }
  #get(id: string) {
    const hook = this.#store.find(id);
    if (!hook) throw new MethodError(errorCode.notFound, "No such webhook.");
    return hook;
  }
  #secret(id: string) {
    const secret = randomBytes(32).toString("base64url");
    this.#secrets.set(id, "hook", "key", secret);
    return secret;
  }
  readonly handlers: Pick<Handlers, keyof typeof webhookMethods> = {
    "webhooks.status": () => this.#status(),
    "webhooks.set": (params) => {
      this.#person(params, params.on);
      const state = this.#status(params);
      if (params.on && params.to !== "here") {
        const expected = state.outside?.confirm ?? state.outside?.name;
        if (params.name && params.name !== expected) throw conflict();
        if (!expected || !params.name) return { ...state, on: this.#store.setting().on };
      }
      this.#switch(params);
      this.#refresh(true);
      return this.#status();
    },
    "webhooks.list": (params) => {
      this.#person(params, false);
      return { webhooks: this.#store.list().map((h) => this.#public(h)) };
    },
    "webhooks.create": async (params) => {
      this.#person(params);
      const checked = webhookMethods["webhooks.create"].params.safeParse(params);
      if (!checked.success)
        throw new MethodError(errorCode.invalidParams, "Check the webhook settings.");
      const plan = checked.data;
      await this.#options.checkFolder(plan.project);
      this.#person(params);
      if (this.#store.list().length >= maxWebhooks)
        throw new MethodError(errorCode.limitReached, "There are already 20 webhooks.");
      const now = this.#options.now();
      const hook = {
        ...plan,
        id: newId(),
        createdAt: now,
        updatedAt: now,
        address: null,
        wrongSignatures: 0,
      };
      const secret = this.#secret(hook.id);
      try {
        this.#store.save(hook);
      } catch (error) {
        this.#secrets.remove(hook.id);
        throw error;
      }
      this.#refresh();
      return { webhook: this.#public(hook), secret };
    },
    "webhooks.update": async (params) => {
      const disable = params.enabled === false && Object.keys(params).length === 3;
      this.#person(params, !disable);
      const { id, ifUpdatedAt, ...patch } = params;
      const previous = this.#get(id);
      if (previous.updatedAt !== ifUpdatedAt) throw conflict();
      const next = webhookSchema.safeParse({
        ...previous,
        ...patch,
        updatedAt: Math.max(this.#options.now(), ifUpdatedAt + 1),
      });
      if (!next.success)
        throw new MethodError(errorCode.invalidParams, "Check the webhook settings.");
      if (patch.project || patch.enabled === true)
        await this.#options.checkFolder(next.data.project);
      this.#person(params, !disable);
      const current = this.#get(id);
      if (current.updatedAt !== ifUpdatedAt) throw conflict();
      next.data.wrongSignatures = current.wrongSignatures;
      this.#store.save(next.data);
      this.#refresh();
      return { webhook: this.#public(next.data) };
    },
    "webhooks.newSecret": (params) => {
      this.#person(params);
      const hook = this.#get(params.id);
      const secret = this.#secret(hook.id);
      this.#publish();
      return { webhook: this.#public(hook), secret };
    },
    "webhooks.delete": (params) => {
      this.#person(params);
      this.#store.delete(this.#get(params.id).id);
      this.#refresh();
      return {};
    },
    "webhooks.deliveries": (params) => {
      this.#person(params, false);
      this.#prune();
      return { deliveries: this.#store.history(this.#get(params.id).id) };
    },
    "webhooks.again": async (params) => {
      this.#person(params);
      this.#prune();
      const hook = this.#get(params.id);
      const saved = this.#store.kept(hook.id, params.delivery);
      if (!saved)
        throw new MethodError(errorCode.notFound, "The signed body is no longer available.");
      const { event, deliveryId } = saved.receipt;
      const result = this.#take(
        hook,
        saved.body,
        this.#options.now(),
        { event, deliveryId, old: false, invalid: false },
        true,
      );
      return { delivery: "outcome" in result ? result : await this.#runs.wait(result) };
    },
  };

  async receive(input: Incoming): Promise<{ status: number }> {
    if (this.#stopped || !this.#options.isHub()) return { status: 503 };
    const began = performance.now();
    try {
      requireDurableWrite(this.#options.db);
      const hook = this.#store.find(input.hook);
      const signed = verify(
        input,
        hook?.sender,
        hook && this.#secrets.value(hook.id, "hook", "key"),
      );
      if (!signed || !hook) {
        this.#store.wrong(input.hook);
        if (hook) this.#publish();
        await delay(Math.max(0, 10 - (performance.now() - began)));
        return { status: 401 };
      }
      const result = this.#take(hook, input.body, input.at, signed, false);
      if ("outcome" in result) {
        if (result.outcome === "too-large") return { status: 413 };
        if (result.outcome === "over-limit") return { status: 429 };
      }
      return { status: 202 };
    } catch {
      return { status: 503 };
    }
  }

  #take(
    hook: Webhook,
    body: Uint8Array,
    at: number,
    signed: NonNullable<ReturnType<typeof verify>>,
    again: boolean,
  ): Receipt | WebhookDelivery {
    const { event, deliveryId, old, invalid } = signed;
    const receipt = {
      id: newId(),
      at,
      deliveryId,
      event,
      bytes: body.byteLength,
      kept: body.byteLength <= maxWebhookKeptBytes,
    };
    const result = inTransaction(this.#options.db, () => {
      requireDurableWrite(this.#options.db);
      const decide = (): Receipt | WebhookDelivery => {
        if (body.byteLength > maxWebhookBodyBytes) return { ...receipt, outcome: "too-large" };
        if (!this.open() || !hook.enabled) return { ...receipt, outcome: "off" };
        if (old) return { ...receipt, outcome: "too-old" };
        if (invalid)
          return { ...receipt, outcome: "failed", reason: "Missing or invalid delivery headers." };
        let raw: string;
        let value: unknown;
        try {
          raw = new TextDecoder("utf-8", { fatal: true }).decode(body);
          value = parseExactly(raw);
        } catch {
          return { ...receipt, outcome: "failed", reason: "The body is not valid JSON." };
        }
        if (!again && deliveryId && this.#store.seen(hook.id, deliveryId))
          return { ...receipt, outcome: "seen" };
        if (!again && !matchesWebhook(hook.filter, event, value))
          return { ...receipt, outcome: "filtered" };
        if (this.#store.atLimit(hook, this.#options.now()))
          return { ...receipt, outcome: "over-limit" };
        this.#store.queue({
          hook: hook.id,
          version: hook.updatedAt,
          receipt,
          text: prompt(hook.prompt, event, value, raw),
        });
        return receipt;
      };
      const delivery = decide();
      this.#store.record(hook.id, delivery, body);
      return delivery;
    });
    this.#publish();
    if (!("outcome" in result)) this.#runs.wake();
    return result;
  }
}
