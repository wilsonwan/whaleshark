import {
  appRequest,
  appMessage,
  visualPolicy,
  type Params,
  type Result,
} from "@whaleshark/protocol";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { sessionDraft } from "../composer";
import { connectionId, useConnection, useSource } from "../sessions";
import {
  getAppearance,
  showsDark,
  subscribeAppearance,
  subscribeSystem,
  systemDark,
} from "../theme";
import { appStyles } from "./style";
import { cx } from "../ui/classes";
import { Button } from "../ui/Button";
import { useVisuals } from "./context";
import { QuietLine } from "./VisualBody";

type Page = Result<"mcp.app">;
type Call = NonNullable<Params<"mcp.app">["call"]>;
type Question = { title: string; text: string; answer: (yes: boolean) => void };
function origins(values: string[] = [], connect = false) {
  return values.flatMap((value) => {
    if (
      !/^https:\/\/[\w.-]+(:\d+)?\/?$/i.test(value) &&
      !(connect && /^wss:\/\/[\w.-]+(:\d+)?\/?$/i.test(value))
    )
      return [];
    try {
      const url = new URL(value);
      return url.host === location.host ? [] : [url.origin];
    } catch {
      return [];
    }
  });
}

export function McpApp({ app, name }: { app: string; name: string }) {
  const source = useSource();
  const session = useVisuals()?.session;
  const room = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [page, setPage] = useState<Page>();
  const [question, setQuestion] = useState<Question>();
  const [allowed, setAllowed] = useState<Question>();
  useEffect(() => {
    if (!question) return;
    const timer = window.setTimeout(() => setAllowed(question), 500);
    return () => window.clearTimeout(timer);
  }, [question]);
  const [width, setWidth] = useState<number>();
  const [height, setHeight] = useState(240);
  const [full, setFull] = useState(false);
  const connected = connectionId(useConnection());
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!room.current || !source.mcpApp) return;
    const observer = new IntersectionObserver((entries) => {
      setVisible(entries.at(-1)?.isIntersecting ?? false);
    });
    observer.observe(room.current);
    return () => observer.disconnect();
  }, [source]);

  const loading = useRef<Promise<unknown>>(undefined);
  useEffect(() => {
    return () => {
      loading.current = undefined;
    };
  }, [app, session, source, connected]);

  const needsPage = useEffectEvent(() => !page?.html && !page?.gone);
  useEffect(() => {
    if (
      !visible ||
      connected === null ||
      !session ||
      !source.mcpApp ||
      loading.current ||
      !needsPage()
    )
      return;
    const request = source.mcpApp({ session, app });
    loading.current = request;
    void request.then((reply) => {
      if (loading.current !== request) return;
      loading.current = undefined;
      setPage(reply.ok ? reply.value : {});
    });
  }, [app, session, source, visible, connected]);

  useLayoutEffect(() => {
    const container = room.current;
    const target = frame.current?.contentWindow;
    if (!container || !page?.html || !session || !target || !source.mcpApp) return;
    const request = source.mcpApp;
    const csp = {
      resourceDomains: origins(page.csp?.resourceDomains),
      connectDomains: origins(page.csp?.connectDomains, true),
    };
    const policy = visualPolicy(csp.resourceDomains.join(" "), csp.connectDomains.join(" "));
    const html =
      '<meta http-equiv="Content-Security-Policy" content="' +
      policy +
      '"><meta name="referrer" content="no-referrer">' +
      page.html;
    const startup = window.setTimeout(() => setPage({}), 10000);
    let phase = "loading";
    let live = true;
    const pending = new Set<string | number>();
    const questions: Question[] = [];
    let size: { width?: number; height?: number } = {};
    const resize = () => {
      if (questions.length) return;
      if (size.width !== undefined) setWidth(Math.max(120, Math.min(1200, Math.ceil(size.width))));
      if (size.height !== undefined) setHeight(Math.min(640, Math.max(80, Math.ceil(size.height))));
      size = {};
    };
    const ask = (question: Question) => {
      questions.push({
        ...question,
        answer: (yes) => {
          questions.shift();
          resize();
          setAllowed(undefined);
          setQuestion(questions[0]);
          question.answer(yes);
        },
      });
      if (questions.length === 1) setQuestion(questions[0]);
    };
    const send = (fields: object) => target.postMessage({ jsonrpc: "2.0", ...fields }, "*");
    const notify = (method: string, params: unknown) =>
      send({ method: "ui/notifications/" + method, params });
    const fullscreen = () => document.fullscreenElement === container;
    const mode = () => (fullscreen() ? "fullscreen" : "inline");
    let displayed = mode();
    setFull(displayed === "fullscreen");
    const display = () => ({
      displayMode: displayed,
      containerDimensions: { maxHeight: displayed === "fullscreen" ? window.innerHeight : 640 },
    });
    const fullscreenChanged = () => {
      if (displayed === mode()) return;
      displayed = mode();
      setFull(fullscreen());
      if (phase === "ready") notify("host-context-changed", display());
    };
    let current: ReturnType<typeof appStyles> | undefined;
    const appearance = () => {
      const theme = showsDark(getAppearance().mode, systemDark()) ? "dark" : "light";
      current = appStyles(theme);
      return { theme, styles: { variables: current.variables } };
    };
    const sendFonts = () => {
      const style = current;
      if (!style) return;
      void style.fonts.then((fonts) => {
        if (live && current === style && fonts)
          notify("host-context-changed", {
            styles: { variables: style.variables, css: { fonts } },
          });
      });
    };
    const changed = () => {
      if (phase === "waiting") current = undefined;
      if (phase !== "ready") return;
      notify("host-context-changed", appearance());
      sendFonts();
    };
    const stopAppearance = subscribeAppearance(changed);
    const stopSystem = subscribeSystem(changed);
    document.addEventListener("fullscreenchange", fullscreenChanged);
    let initialMode = displayed;
    const receive = async (event: MessageEvent<unknown>) => {
      if (event.source !== target || event.origin !== "null") return;
      const message = appMessage.safeParse(event.data).data;
      if (!message) {
        const rejected = appRequest.safeParse(event.data).data;
        if (rejected)
          send({ id: rejected.id, error: { code: -32600, message: "Invalid request." } });
        return;
      }
      const { method, params } = message;
      if (method === "ui/notifications/sandbox-proxy-ready" && phase === "loading") {
        phase = "starting";
        return notify("sandbox-resource-ready", { html });
      }
      if (method === "ui/initialize" && phase === "starting") {
        initialMode = displayed;
        phase = "waiting";
        return send({
          id: message.id,
          result: {
            protocolVersion: params.protocolVersion,
            hostInfo: { name: "Whaleshark", version: "1" },
            hostCapabilities: { openLinks: {}, serverTools: {}, sandbox: { permissions: {}, csp } },
            hostContext: {
              ...appearance(),
              availableDisplayModes: ["inline", "fullscreen"],
              ...display(),
            },
          },
        });
      }
      if (method === "ui/notifications/initialized" && phase === "waiting") {
        window.clearTimeout(startup);
        phase = "ready";
        if (initialMode !== displayed) notify("host-context-changed", display());
        if (current) sendFonts();
        else changed();
        notify("tool-input", { arguments: page.input });
        return notify("tool-result", page.result);
      }
      if (phase === "ready" && method === "ui/notifications/size-changed") {
        Object.assign(size, params);
        resize();
        return;
      }
      if (!("id" in message)) return;
      const id = message.id;
      const refuse = () => send({ id, error: { code: -32601, message: "Not allowed." } });
      if (phase !== "ready" || pending.has(id) || pending.size >= 16) return refuse();
      pending.add(id);
      const done = (result?: object) => {
        pending.delete(id);
        if (!live) return;
        if (result) send({ id, result });
        else refuse();
      };
      if (method === "ui/request-display-mode") {
        try {
          if (params.mode === "inline" && fullscreen()) await document.exitFullscreen();
          else if (
            params.mode === "fullscreen" &&
            !document.fullscreenElement &&
            document.activeElement === frame.current &&
            navigator.userActivation?.isActive
          )
            await container.requestFullscreen();
        } catch {
          return done({ mode: mode() });
        }
        return done({ mode: mode() });
      }
      if (method === "tools/call") {
        const call: Call = {
          name: params.name,
          arguments: params.arguments ?? {},
        };
        const run = async (approval?: string) => {
          const response = await request({ app, session, call: { ...call, approval } });
          if (!live) return;
          if (!response.ok) return done();
          const { confirm } = response.value;
          if (confirm) {
            ask({
              title: "Run " + call.name + "?",
              text: JSON.stringify(call.arguments, null, 2),
              answer: (yes) => {
                if (yes) void run(confirm);
                else done();
              },
            });
          } else done(response.value.result);
        };
        return run();
      }
      if (method === "ui/open-link") {
        const url = new URL(params.url).href;
        return ask({
          title: "Open this link?",
          text: url,
          answer: (yes) => {
            if (yes) window.open(url, "_blank", "noopener,noreferrer");
            done(yes ? {} : undefined);
          },
        });
      }
      if (method === "ui/message") {
        const text = [params.content]
          .flat()
          .map((block) => block.text)
          .join("\n");
        return ask({
          title: "Add to your message?",
          text,
          answer: (yes) => {
            if (yes) {
              const draft = sessionDraft(source, session);
              draft.update({ text: [draft.read().text, text].filter(Boolean).join("\n") });
            }
            done(yes ? {} : undefined);
          },
        });
      }
      done();
    };
    const listener = (event: MessageEvent<unknown>) => void receive(event);
    window.addEventListener("message", listener);
    return () => {
      live = false;
      window.clearTimeout(startup);
      window.removeEventListener("message", listener);
      stopAppearance();
      stopSystem();
      document.removeEventListener("fullscreenchange", fullscreenChanged);
      if (phase === "ready") send({ id: "close", method: "ui/resource-teardown", params: {} });
    };
  }, [app, page, source, session]);

  if (page?.gone) return <QuietLine>This app can no longer be shown.</QuietLine>;
  if (!page?.html && (page || (visible && connected === null)))
    return (
      <div ref={room}>
        <QuietLine>The MCP server is away.</QuietLine>
      </div>
    );
  return (
    <div ref={room} className="flex min-h-px flex-col overflow-hidden rounded-card bg-sheet">
      {page && (
        <>
          <div className="flex justify-end p-1">
            <Button
              size="small"
              variant="quiet"
              onClick={() => {
                void (full ? document.exitFullscreen() : room.current?.requestFullscreen());
              }}
            >
              {full ? "Exit full screen" : "Full screen"}
            </Button>
          </div>
          <iframe
            ref={frame}
            title={name}
            sandbox="allow-scripts"
            allow="camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'"
            referrerPolicy="no-referrer"
            src="./mcp-app.html"
            className="min-h-0 w-full max-w-full border-0"
            style={{ width: full ? undefined : width, height: full ? "100%" : height }}
          />
          {question && (
            <div
              className={cx(
                "space-y-2 rounded-card border border-line p-3 text-small",
                full && "absolute inset-x-0 bottom-0 bg-sheet",
              )}
            >
              <p>{question.title}</p>
              <pre className="max-h-36 overflow-auto break-all whitespace-pre-wrap">
                {question.text}
              </pre>
              <div className="flex justify-end gap-2">
                <Button size="small" onClick={() => question.answer(false)}>
                  Cancel
                </Button>
                <Button
                  size="small"
                  disabled={allowed !== question}
                  onClick={() => question.answer(true)}
                >
                  Allow
                </Button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
