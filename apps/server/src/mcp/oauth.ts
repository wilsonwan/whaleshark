import { isDeepStrictEqual } from "node:util";
import { errorCode, type ParsedParams, type McpDefinition } from "@whaleshark/protocol";
import { MethodError } from "../method-error.ts";
import type { Call } from "../methods.ts";
import type { SessionClock } from "../timeline.ts";
import { OAuthHttp, timeout, Unreachable, type Http } from "./http.ts";
import { authorize, exchange } from "./oauth-provider.ts";
import type { SignIn } from "./oauth-data.ts";
import { oauth, type Secrets } from "./secrets.ts";

type Peer = Call["transfers"];
type Attempt = {
  peer: Peer;
  controller: AbortController;
  expires: number;
  timer: unknown;
  manual: ReturnType<Secrets["manual"]>;
  headers?: Record<string, string>;
  grant?: Awaited<ReturnType<typeof authorize>>;
};
type Transport = McpDefinition["transport"];
const failed = () =>
  new MethodError(errorCode.authenticationFailed, "MCP sign-in failed. Start sign-in again.");
const isTemporary = (error: unknown) =>
  error instanceof Unreachable ||
  (error instanceof MethodError && error.code === errorCode.timedOut);
const later = () =>
  new MethodError(
    errorCode.timedOut,
    "The sign-in of this MCP server cannot be renewed now. Try again shortly.",
  );
const unsupported = () =>
  new MethodError(
    errorCode.unsupported,
    "Use an HTTPS MCP server with OAuth and a provider that supports PKCE S256.",
  );
const skewMs = 60000;
const conflict = (transport: Http) =>
  transport.secretHeaders.some((name) => name.toLowerCase() === "authorization");

export class OAuth {
  readonly http: OAuthHttp;
  #clock: SessionClock;
  #secrets: Secrets;
  #transport: (id: string) => Transport;
  #notify: (id?: string) => void;
  #pending = new Map<string, Attempt>();
  #expiredAttempts = new Map<string, WeakSet<Peer>>();
  #expiryTimers = new Map<string, unknown>();
  #refreshing = new Map<string, { controller: AbortController; result: Promise<void> }>();

  constructor(
    clock: SessionClock,
    secrets: Secrets,
    transport: (id: string) => Transport,
    notify: (id?: string) => void,
  ) {
    this.http = new OAuthHttp(clock);
    this.#clock = clock;
    this.#secrets = secrets;
    this.#transport = transport;
    this.#notify = notify;
  }

  #http(id: string) {
    const transport = this.#transport(id);
    if (!oauth(transport)) throw unsupported();
    return transport;
  }

  #drop(id: string, attempt: Attempt, expired = false) {
    if (this.#pending.get(id) !== attempt) return;
    this.#pending.delete(id);
    this.#clock.clearTimeout(attempt.timer);
    if (expired) {
      const peers = this.#expiredAttempts.get(id) ?? new WeakSet<Peer>();
      peers.add(attempt.peer);
      this.#expiredAttempts.set(id, peers);
    }
    attempt.controller.abort(expired ? timeout() : failed());
  }

  get busy(): boolean {
    return this.#pending.size > 0;
  }

  disconnect(peer: Peer) {
    for (const [id, attempt] of this.#pending) if (attempt.peer === peer) this.#drop(id, attempt);
  }

  cancel(id: string, peer: Peer) {
    this.#http(id);
    const attempt = this.#pending.get(id);
    if (attempt && attempt.peer !== peer) throw failed();
    if (attempt) this.#drop(id, attempt);
    return {};
  }

  stop() {
    this.#expiredAttempts.clear();
    for (const id of this.#expiryTimers.keys()) this.#clearExpiry(id);
    for (const id of this.#pending.keys()) this.changed(id);
    for (const id of this.#refreshing.keys()) this.changed(id);
  }

  #abortRefresh(id: string) {
    this.#refreshing.get(id)?.controller.abort();
    this.#refreshing.delete(id);
  }

  cancelAttempt(id: string) {
    const attempt = this.#pending.get(id);
    if (attempt) this.#drop(id, attempt);
  }

  changed(id: string) {
    this.cancelAttempt(id);
    this.#expiredAttempts.delete(id);
    this.#clearExpiry(id);
    this.#abortRefresh(id);
  }

  #check(id: string, attempt: Attempt, transport: Http) {
    if (this.#clock.now() >= attempt.expires) this.#drop(id, attempt, true);
    attempt.controller.signal.throwIfAborted();
    if (
      transport !== this.#transport(id) ||
      !isDeepStrictEqual(this.#secrets.values(id, transport), attempt.headers) ||
      !isDeepStrictEqual(this.#secrets.manual(id, transport), attempt.manual)
    )
      throw failed();
  }

  async start({ server: id, redirect }: ParsedParams<"mcp.signInStart">, peer: Peer) {
    const start = this.#clock.now();
    const deadline = start + 120000;
    const transport = this.#http(id);
    if (conflict(transport))
      throw new MethodError(
        errorCode.invalidParams,
        "Remove the Authorization secret header before signing in with OAuth.",
      );
    if (!transport.url.startsWith("https:")) throw unsupported();
    if (this.#pending.has(id))
      throw new MethodError(
        errorCode.conflict,
        "Sign-in is already in progress for this MCP server.",
      );
    if (this.#pending.size >= 4)
      throw new MethodError(
        errorCode.limitReached,
        "Four MCP sign-ins are in progress. Finish or cancel one first.",
      );
    this.#expiredAttempts.get(id)?.delete(peer);
    const attempt: Attempt = {
      peer,
      controller: new AbortController(),
      expires: start + 600000,
      timer: undefined,
      manual: {},
    };
    this.#pending.set(id, attempt);
    attempt.timer = this.#clock.setTimeout(() => this.#drop(id, attempt, true), deadline - start);
    try {
      attempt.manual = this.#secrets.manual(id, transport);
      attempt.headers = this.#secrets.values(id, transport);
      const grant = await authorize(
        this.http,
        { signal: attempt.controller.signal, deadline },
        transport,
        redirect,
        attempt.manual,
      );
      this.#check(id, attempt, transport);
      if (this.#clock.now() >= deadline) throw timeout();
      this.#clock.clearTimeout(attempt.timer);
      attempt.timer = this.#clock.setTimeout(
        () => this.#drop(id, attempt, true),
        attempt.expires - this.#clock.now(),
      );
      attempt.grant = grant;
      return grant.result;
    } catch (error) {
      this.#drop(id, attempt);
      throw error instanceof MethodError ? error : unsupported();
    }
  }

  async finish({ server: id, code, state }: ParsedParams<"mcp.signInFinish">, peer: Peer) {
    const transport = this.#http(id);
    const attempt = this.#pending.get(id);
    if (!attempt && this.#expiredAttempts.get(id)?.delete(peer)) throw timeout();
    if (!attempt || attempt.peer !== peer || !attempt.grant) throw failed();
    const { client, verifier, redirect, state: expected, result } = attempt.grant;
    attempt.grant = undefined;
    try {
      this.#check(id, attempt, transport);
      if (state !== expected) throw failed();
      if (result.confirmClientSecret) {
        attempt.manual.binding = { issuer: client.issuer, tokenEndpoint: client.tokenEndpoint };
        this.#secrets.bind(id, transport, client.clientSecret!, attempt.manual.binding);
      }
      const tokens = await exchange(
        this.http,
        { signal: attempt.controller.signal, deadline: attempt.expires },
        client,
        { code, verifier, redirect },
        () => this.#clock.now(),
      );
      this.#check(id, attempt, transport);
      this.#secrets.publish(id, transport, client, tokens, false);
      this.#abortRefresh(id);
      this.#scheduleExpiry(id, transport);
      this.#notify(id);
      return {};
    } catch (error) {
      if (
        error instanceof MethodError &&
        (error.code === errorCode.timedOut || error.code === errorCode.limitReached)
      )
        throw error;
      throw failed();
    } finally {
      this.#drop(id, attempt);
    }
  }

  signOut(id: string) {
    const transport = this.#http(id);
    this.changed(id);
    this.#invalidate(id, transport);
    return {};
  }

  #clearExpiry(id: string) {
    this.#clock.clearTimeout(this.#expiryTimers.get(id));
    this.#expiryTimers.delete(id);
  }

  watchExpiry(id: string, transport: Http) {
    if (this.#scheduleExpiry(id, transport)) this.#notify(id);
  }

  #scheduleExpiry(id: string, transport: Http) {
    this.#clearExpiry(id);
    const current = this.#secrets.current(id, transport);
    if (!current || current.refreshToken || current.expires === null) return false;
    const delay = current.expires - skewMs - this.#clock.now();
    if (delay <= 0) {
      this.#secrets.pruneServer(id, transport, { expired: current.generation });
      return true;
    }
    const timer = this.#clock.setTimeout(
      () => this.watchExpiry(id, this.#http(id)),
      Math.min(delay, 2_147_483_647),
    );
    this.#expiryTimers.set(id, timer);
    return false;
  }

  #invalidate(id: string, transport: Http) {
    this.#clearExpiry(id);
    try {
      this.#secrets.retire(id);
      this.#secrets.pruneServer(id, transport);
    } catch {
      throw new MethodError(
        errorCode.failed,
        "Cannot remove the MCP sign-in. Check the private credential folder and try again.",
      );
    } finally {
      this.#notify(id);
    }
  }

  current(id: string, transport: Http) {
    if (conflict(transport)) return;
    return this.#secrets.current(id, transport);
  }

  available(id: string, transport: Http, retireExpired = false) {
    const current = this.current(id, transport);
    if (
      current &&
      current.expires !== null &&
      !current.refreshToken &&
      current.expires <= this.#clock.now() + skewMs
    ) {
      if (retireExpired) this.#invalidate(id, transport);
      return;
    }
    return current;
  }

  async before(id: string, transport: Http) {
    const current = this.current(id, transport);
    if (!current) throw failed();
    const active = this.#refreshing.get(id);
    if (active) await active.result;
    else if (current.expires !== null && current.expires <= this.#clock.now() + skewMs)
      await this.#refresh(id, current);
  }

  async response(id: string, transport: Http, generation: string, status: number) {
    const current = this.current(id, transport);
    if (!current || current.generation !== generation) return;
    if (status === 401) {
      if (current.untested) {
        this.#invalidate(id, transport);
        throw failed();
      }
      await this.#refresh(id, current);
    } else if (status >= 200 && status < 300 && current.untested) {
      this.#secrets.accepted(id, generation);
    }
  }

  #refresh(id: string, current: SignIn) {
    const active = this.#refreshing.get(id);
    if (active) return active.result;
    const controller = new AbortController();
    const run = async () => {
      if (!current.refreshToken) throw failed();
      const tokens = await exchange(
        this.http,
        controller,
        current,
        { refreshToken: current.refreshToken },
        () => this.#clock.now(),
      );
      controller.signal.throwIfAborted();
      const transport = this.#http(id);
      const latest = this.#secrets.current(id, transport);
      if (latest?.generation !== current.generation || latest.clientSecret !== current.clientSecret)
        throw failed();
      this.#secrets.publish(id, transport, current, tokens, true);
      this.#notify();
    };
    const result = run()
      .catch((error: unknown) => {
        if (error instanceof MethodError && error.code === errorCode.limitReached) throw error;
        if (!controller.signal.aborted && isTemporary(error)) throw later();
        if (!controller.signal.aborted) this.#invalidate(id, this.#http(id));
        throw failed();
      })
      .finally(() => {
        if (this.#refreshing.get(id)?.controller === controller) this.#refreshing.delete(id);
      });
    this.#refreshing.set(id, { controller, result });
    return result;
  }
}
