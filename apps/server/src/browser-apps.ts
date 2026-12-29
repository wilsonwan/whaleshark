import { androidAppName, browserOpenInUse, errorCode } from "@whaleshark/protocol";
import type { ClientRequester } from "./connection.ts";

const alternatives =
  "Use show_page for a page in the conversation, or desktop_open with a browser program if this session has a desktop of its own.";

export class BrowserOpenRefused extends Error {
  readonly code: typeof errorCode.browserUnavailable | typeof errorCode.notAllowed;

  constructor(code: BrowserOpenRefused["code"], reason: string) {
    super(`${code}: ${reason}`);
    this.code = code;
  }
}

interface App {
  kind: "phone" | "older" | "desktop";
  showing: Map<string, () => void>;
}

export class BrowserApps {
  #apps = new Map<ClientRequester, App>();

  connect(requester: ClientRequester, name: string, phone?: string) {
    const isPhone = phone !== undefined || name === androidAppName;
    const canOpen = requester.open && requester.act && browserOpenInUse(requester.features);
    if (
      !isPhone &&
      !canOpen &&
      name !== "whaleshark-desktop" &&
      !requester.features.includes("clientRequests")
    )
      return;
    this.#apps.set(requester, {
      kind: isPhone ? "phone" : canOpen ? "desktop" : "older",
      showing: new Map(),
    });
  }

  disconnect(requester: ClientRequester) {
    this.#apps.delete(requester);
  }

  used(requester?: ClientRequester) {
    if (!requester) return;
    const app = this.#apps.get(requester);
    if (app) {
      this.#apps.delete(requester);
      this.#apps.set(requester, app);
    }
    return app;
  }

  showing(session: string, requester?: ClientRequester) {
    const app = this.used(requester);
    if (!app) return;
    const leave = () => {
      if (app.showing.get(session) === leave) app.showing.delete(session);
    };
    app.showing.set(session, leave);
    return leave;
  }

  choose(session: string) {
    let last: ClientRequester | undefined;
    let showing: ClientRequester | undefined;
    let older = false;
    for (const [requester, app] of this.#apps) {
      if (app.kind === "older") older = true;
      if (app.kind !== "desktop") continue;
      last = requester;
      if (app.showing.has(session)) showing = requester;
    }
    const chosen = showing ?? last;
    if (chosen) return chosen;
    const reason = older
      ? "The connected desktop app is too old to open a browser page for you. Update the desktop app."
      : this.#apps.size
        ? "Only a phone is connected. You need a desktop app to open a browser page."
        : "No app is connected. You need a connected desktop app to open a browser page.";
    throw new BrowserOpenRefused(errorCode.browserUnavailable, `${reason} ${alternatives}`);
  }
}
