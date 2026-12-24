import { entityIdSchema, maxEntityIdLength } from "@whaleshark/protocol";
import type {
  BrowserWindow,
  IpcMain,
  IpcMainEvent,
  NotificationConstructorOptions,
} from "electron";
import { notificationChannels as channels } from "./notification-channels";
import { fromOwnPage } from "./window-controls";

interface Delivery {
  on(event: "show" | "failed" | "click", listener: () => void): unknown;
  on(event: "action", listener: (details: { actionIndex: number }) => void): unknown;
  on(event: "reply", listener: (details: { reply: string }) => void): unknown;
  on(event: "close", listener: (details: { reason?: string }) => void): unknown;
  show(): void;
  close(): void;
}

interface Platform {
  supported(): boolean;
  create(options: NotificationConstructorOptions): Delivery;
  badge(count: number): boolean;
  flash(on: boolean): void;
  linux: boolean;
  /** Whether the screen is locked, so that whoever is there may not be the person. */
  locked(): boolean;
  localServer: boolean;
  icon?: string;
  log(field: string): void;
}

function validKey(key: unknown, localServer: boolean): key is string {
  if (typeof key !== "string" || key.length > 13 + 2 * maxEntityIdLength) return false;
  const slash = key.indexOf("/");
  const machine = key.slice(0, slash);
  return (
    slash > 0 &&
    (machine === "local" ? localServer : /^[a-f0-9]{12}$/.test(machine)) &&
    entityIdSchema.safeParse(key.slice(slash + 1)).success
  );
}

function plain(value: unknown, limit: number): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= limit * 2 &&
    Array.from(value).length <= limit &&
    !/[\p{Cc}\p{Zl}\p{Zp}\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/u.test(
      value,
    )
  );
}

function literalBody(body: string) {
  return body.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

interface Answerable {
  token: string;
  buttons: string[];
  reply?: string;
}

function answerable(value: unknown): Answerable | undefined {
  const { token, buttons, reply } = (value ?? {}) as Record<string, unknown>;
  if (typeof token !== "string" || !/^\d{1,16}$/.test(token)) return;
  if (!Array.isArray(buttons) || buttons.length > 2) return;
  if (!buttons.every((text) => plain(text, 40))) return;
  if (reply !== undefined && !plain(reply, 40)) return;
  return { token, buttons, reply };
}

export function installNotifications(
  ipc: Pick<IpcMain, "on" | "handle">,
  window: BrowserWindow,
  platform: Platform,
) {
  const current = new Map<string, { item: Delivery; finish: () => void }>();
  let closing = false;
  let flashing = false;
  const alive = () => !closing && !window.isDestroyed() && !window.webContents.isDestroyed();
  const own = (event: Pick<IpcMainEvent, "sender" | "senderFrame">) =>
    alive() && fromOwnPage(window, event);
  const focused = () => window.isVisible() && !window.isMinimized() && window.isFocused();
  function supported() {
    try {
      return platform.supported();
    } catch {
      return false;
    }
  }
  function flash(on: boolean) {
    if (flashing === on) return;
    try {
      platform.flash(on);
      flashing = on;
    } catch {
      return;
    }
  }
  function close(key: string) {
    const delivery = current.get(key);
    if (!delivery) return;
    current.delete(key);
    delivery.finish();
    try {
      delivery.item.close();
    } catch {
      return;
    }
  }
  function show(value: unknown) {
    const { key, title, body, silent, urgency, answer } = (value ?? {}) as Record<string, unknown>;
    if (key === "test") {
      if (title !== "Whaleshark") return platform.log("title");
      if (body !== "Notifications are working") return platform.log("body");
      if (silent !== false) return platform.log("silent");
      if (urgency !== "normal") return platform.log("urgency");
    } else if (!validKey(key, platform.localServer)) return platform.log("key");
    if (!plain(title, 100)) return platform.log("title");
    if (!plain(body, 200)) return platform.log("body");
    if (typeof silent !== "boolean") return platform.log("silent");
    if (urgency !== "normal" && urgency !== "low") return platform.log("urgency");
    const answers = answer === undefined || key === "test" ? undefined : answerable(answer);
    if (answer !== undefined && !answers) return platform.log("answer");
    if (!supported()) return;
    close(key);
    return new Promise<void>((finish) => {
      try {
        const item = platform.create({
          title,
          body: platform.linux ? literalBody(body) : body,
          silent,
          urgency,
          ...(platform.icon && { icon: platform.icon }),
          ...(answers?.buttons.length && {
            actions: answers.buttons.map((text) => ({ type: "button" as const, text })),
          }),
          ...(answers?.reply && { hasReply: true, replyPlaceholder: answers.reply }),
        });
        const active = () => current.get(key)?.item === item && alive();
        const release = () => {
          if (current.get(key)?.item === item) {
            current.delete(key);
            finish();
          }
        };
        item.on("close", ({ reason }) => {
          // Windows then keeps it in its notification centre, where it can still be clicked.
          if (platform.linux || reason !== "timedOut") release();
        });
        item.on("failed", release);
        item.on("show", () => {
          if (key !== "test" && active() && urgency === "normal" && !focused()) flash(true);
        });
        const open = () => {
          if (!active()) return;
          close(key);
          if (key === "test") return;
          if (window.isMinimized()) window.restore();
          window.show();
          window.focus();
          if (alive()) window.webContents.send(channels.click, key);
        };
        item.on("click", open);
        if (answers) {
          const { token } = answers;
          const give = (given: { button: number } | { reply: string }) => {
            if (!active()) return;
            if (platform.locked()) return open();
            close(key);
            window.webContents.send(channels.answer, { token, ...given });
          };
          item.on("action", ({ actionIndex: button }) => give({ button }));
          item.on("reply", ({ reply }) => give({ reply }));
        }
        if (current.size >= 24) close(current.keys().next().value!);
        current.set(key, { item, finish });
        item.show();
      } catch {
        current.delete(key);
        finish();
      }
    });
  }

  ipc.handle(channels.supported, (event) => own(event) && supported());
  ipc.handle(channels.focused, (event) => own(event) && focused());
  ipc.handle(channels.setBadge, (event, count: unknown) => {
    if (!own(event)) return false;
    if (typeof count !== "number" || !Number.isInteger(count) || count < 0 || count > 9999) {
      platform.log("count");
      return false;
    }
    try {
      return platform.linux && platform.badge(count);
    } catch {
      return false;
    }
  });
  ipc.handle(channels.show, (event, value: unknown) => (own(event) ? show(value) : undefined));
  ipc.on(channels.close, (event, key: unknown) => {
    if (!own(event)) return;
    if (!validKey(key, platform.localServer)) return platform.log("key");
    close(key);
  });
  function report() {
    if (!alive()) return;
    const focus = focused();
    if (focus) flash(false);
    window.webContents.send(channels.focusChange, focus);
  }
  window.on("focus", report);
  window.on("blur", report);
  window.on("show", report);
  window.on("hide", report);
  window.on("minimize", report);
  window.on("restore", report);
  function retirePage() {
    for (const key of current.keys()) close(key);
  }
  function shutdown() {
    closing = true;
    retirePage();
  }
  window.webContents.on("did-start-navigation", (event) => {
    if (event.isMainFrame && !event.isSameDocument) retirePage();
  });
  window.webContents.on("did-navigate", retirePage);
  window.webContents.on("render-process-gone", retirePage);
  window.webContents.on("destroyed", retirePage);
  window.on("close", (event) => {
    if (!event.defaultPrevented) shutdown();
  });
  window.on("closed", shutdown);
}
