import { filmSmoke } from "./browser/film-smoke";
import { browserSmoke } from "./browser/smoke";
import { livePageSmoke } from "./page-live-smoke";
import { pageShell, type Profile } from "./page-shell";
import { prepareResolver } from "./page-test-resolver";
import { readdirSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { app, BrowserWindow, netLog, session, type WebContents } from "electron";
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { createSocket } from "node:dgram";
import { once } from "node:events";
import { createServer } from "node:net";
import { join } from "node:path";
import { logLimit, namesInLog } from "./page-log";
import { Visits } from "./page-visits";
import { waitForEmptyDownloads } from "./smoke-page";
import { watchEnd } from "./smoke-end";
import { noteEnd, notePassed, smokeSteps } from "./smoke-timing";
import {
  pageResponse,
  pageScheme,
  preparePages,
  restrictPageSession,
  registerPageScheme,
  servePages,
  setPageProxy,
  suppressLinks,
} from "./page-view";

const address = "127.0.0.1";

registerPageScheme();

let watched: Visits[] = [];

async function listen(http = false) {
  let seen!: () => void;
  const received = new Promise<void>((resolve) => {
    seen = resolve;
  });
  const visits = new Visits();
  watched.push(visits);
  const tcp = createServer((socket) => {
    hits.tcp++;
    visits.tcp(socket);
    if (!http) seen();
    socket.on("error", () => {});
    if (http)
      socket.once("data", () => {
        hits.requests++;
        seen();
        socket.end(
          "HTTP/1.1 200 OK\r\nConnection: close\r\nAccess-Control-Allow-Origin: *\r\nContent-Length: 0\r\n\r\n",
        );
      });
    else {
      socket.once("data", () => socket.destroy());
      socket.setTimeout(1000, () => socket.destroy());
    }
  });
  const udp = createSocket("udp4");
  const hits = { tcp: 0, udp: 0, requests: 0 };
  udp.on("message", (data, { address, port }) => {
    hits.udp++;
    visits.udp(data, address, port);
    seen();
  });
  tcp.listen(0, address);
  udp.bind(0, address);
  await Promise.all([once(tcp, "listening"), once(udp, "listening")]);
  const info = tcp.address();
  assert(
    info && typeof info !== "string" && info.address === address && info.port > 0,
    "Expected a local TCP listener",
  );
  assert(
    udp.address().address === address && udp.address().port > 0,
    "Expected a local UDP listener",
  );
  return {
    tcp: info.port,
    udp: udp.address().port,
    hits,
    visits,
    received,
    close: () => {
      tcp.close();
      udp.close();
    },
  };
}

async function controlSession(
  mode: "off" | "handlers" | "header" | "control" | "proxy" | "csp" | "navigation",
) {
  const partition = session.fromPartition("test-" + mode);
  if (mode === "proxy") await setPageProxy(partition);
  else {
    await partition.setProxy({ mode: "direct" });
    await partition.forceReloadProxyConfig();
    assert.equal(await partition.resolveProxy("https://probe.listener.test"), "DIRECT");
  }
  const serve = servePages(partition, (html) => {
    const response = pageResponse(html);
    if (mode !== "csp") response.headers.delete("Content-Security-Policy");
    response.headers.delete("X-DNS-Prefetch-Control");
    if (mode !== "header") response.headers.delete("Connection-Allowlist");
    return response;
  });
  return { partition, serve };
}

const cases = [
  "stun-ip",
  "stun-name",
  "turn-ip",
  "turn-name",
  "turn-tcp-ip",
  "turn-tcp-name",
  "hint",
  "dynamic-hint",
  "candidate",
] as const;
type Probe = (typeof cases)[number];

function fixture(
  probe: Probe,
  name: string,
  ports: Awaited<ReturnType<typeof listen>>,
  child: boolean,
) {
  if (probe === "hint")
    return '<link rel="dns-prefetch" href="//' + name + '"><script>console.log("started")</script>';
  if (probe === "dynamic-hint")
    return (
      '<script>document.head.append(Object.assign(document.createElement("link"),{rel:"dns-prefetch",href:"//' +
      name +
      '"}));console.log("started")</script>'
    );
  const host = probe.endsWith("name") ? name : address;
  const turn = probe.startsWith("turn");
  const tcp = probe.includes("tcp");
  const server = turn
    ? {
        urls: "turn:" + host + ":" + (tcp ? ports.tcp + "?transport=tcp" : ports.udp),
        username: "test",
        credential: "test",
      }
    : { urls: "stun:" + host + ":" + ports.udp };
  const candidate = probe === "candidate";
  const script = `<script>
    window.attempt=()=>(async()=>{
      const pc=window.pc=new RTCPeerConnection({iceServers:${JSON.stringify(candidate ? [] : [server])}});
      pc.createDataChannel("test");
      const offer=await pc.createOffer();
      await pc.setLocalDescription(offer);
      ${
        candidate
          ? `
        await pc.setRemoteDescription({type:"answer",sdp:offer.sdp.replace("a=setup:actpass","a=setup:active").replace(/a=ice-ufrag:.+/,"a=ice-ufrag:remote")});
        await pc.addIceCandidate({candidate:"candidate:1 1 UDP 2122260223 127.0.0.1 ${ports.udp} typ host",sdpMLineIndex:0});
      `
          : ""
      }
      console.log("started");
    })().catch(e=>console.log("failed "+e));
    console.log("ready");
  </script>`;
  return child
    ? '<iframe srcdoc="' + script.replaceAll("&", "&amp;").replaceAll('"', "&quot;") + '"></iframe>'
    : script;
}

type Show = Awaited<ReturnType<typeof pageShell>>;

/** Shows a page as the app does. Every mode but "all" then takes away the guards on its contents. */
function testPage(
  show: Show,
  profile: Profile,
  mode: string,
  html: string,
  before?: (wc: WebContents) => void,
  allowPopups = false,
) {
  assert.deepEqual(profile.partition.getPreloadScripts(), []);
  return show(
    profile,
    html,
    (wc) => {
      if (mode !== "all") {
        wc.setWebRTCIPHandlingPolicy("default");
        if (mode !== "navigation") {
          wc.removeAllListeners("will-frame-navigate");
          wc.removeAllListeners("will-navigate");
          wc.removeAllListeners("will-redirect");
        }
      }
      before?.(wc);
    },
    allowPopups,
  );
}

async function run() {
  const home = app.getPath("home");
  assert.equal(app.getPath("userData"), join(home, "profile"));
  app.setPath("downloads", join(home, "downloads"));
  app.setAppLogsPath(join(home, "logs"));
  const step = smokeSteps(app.getPath("userData"), (reason) => failed(new Error(reason)));
  step("Page limits");
  const dns = await listen();
  dns.visits.expect("the resolver", undefined);
  prepareResolver(app, dns.tcp);
  const profiles = {
    all: await preparePages(),
    off: await controlSession("off"),
    header: await controlSession("header"),
    control: await controlSession("control"),
  };
  step.waitFor("the resolver to be asked");
  await dns.received;
  const attempts = [];
  for (const mode of ["off", "header", "all", "control"] as const) {
    for (const probe of cases)
      for (const child of probe.includes("hint") ? [false] : [false, true]) {
        const name = randomUUID() + ".test";
        const ports = await listen();
        const label = [mode, probe, child ? "frame" : "top", name].join(" ");
        ports.visits.expect(
          label,
          probe.endsWith("ip") || probe === "candidate" ? undefined : name,
        );
        attempts.push({ mode, probe, child, name, ports, label });
      }
  }
  const handlers = await controlSession("handlers");
  restrictPageSession(handlers.partition);
  const guards = {
    handlers,
    ...profiles,
    proxy: await controlSession("proxy"),
    csp: await controlSession("csp"),
    navigation: await controlSession("navigation"),
  };
  const checks = [];
  for (const mode of ["off", "all", "header", "proxy", "csp", "navigation"] as const) {
    for (const probe of Object.keys(requests)) {
      if (
        (mode === "navigation" && !navigation.has(probe)) ||
        (mode === "csp" && navigation.has(probe))
      )
        continue;
      if (probe === "preconnect" && mode !== "all" && mode !== "off") continue;
      for (const named of [false, true]) {
        const ports = await listen(true);
        const host = named ? randomUUID() + ".listener.test" : address;
        const mark = randomUUID();
        const label = [mode, probe, host].join(" ");
        ports.visits.expect(label, mark);
        checks.push({ mode, probe, ports, host, mark, label });
      }
    }
  }
  const path = join(home, "logs", "net.json");
  await netLog.startLogging(path, { captureMode: "everything", maxFileSize: logLimit });
  const win = new BrowserWindow({
    show: false,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true,
    },
  });
  await win.loadURL("about:blank");
  const show = pageShell(win);
  const file = join(home, "data", "test.txt");
  await writeFile(file, "test");
  for (const mode of ["off", "all", "csp", "handlers"] as const) {
    for (const allowPopups of [false, true]) {
      step.waitFor(`the limits of a page, ${mode}, popups ${allowPopups ? "allowed" : "refused"}`);
      await capabilities(show, guards[mode], mode, pathToFileURL(file).href, allowPopups);
    }
  }
  await waitForEmptyDownloads(() => readdirSync(join(home, "downloads")));
  step("Page requests");
  for (const { mode, probe, ports, host, mark, label } of checks) {
    step.waitFor(`${label}: the page to load`);
    const target = "http://" + host + ":" + ports.tcp + "/" + mark;
    ports.visits.shownAt = Date.now();
    const { wc, url, loaded, close } = await testPage(
      show,
      guards[mode],
      mode,
      requestPage(probe, target),
    );
    await loaded;
    if (mode === "all") await suppressLinks(wc);
    step.waitFor(`${label}: the page's request`);
    const preconnect =
      probe === "preconnect" && mode === "off" ? once(wc.session, "preconnect") : null;
    await exercise(wc, probe, mode, url);
    if (preconnect) assert.equal((await preconnect)[1], new URL("/", target).href);
    step.waitFor(`${label}: the connection`);
    if (mode === "off" && probe !== "preconnect") await ports.received;
    await close();
  }
  step("Page names");
  for (const { mode, probe, child, name, ports, label } of attempts) {
    step.waitFor(`${label}: the page to open`);
    ports.visits.shownAt = Date.now();
    let attempted = false;
    let settle!: (result: string | Error) => void;
    const started = new Promise<string | Error>((resolve) => {
      settle = resolve;
    });
    const { wc, close } = await testPage(
      show,
      profiles[mode],
      mode,
      fixture(probe, name, ports, child),
      (wc) => {
        // What a page logs and the end of its process can arrive in either order.
        wc.on("console-message", ({ message }) => {
          if (message === "started" || message.startsWith("failed ")) settle(message);
          if (message !== "ready") return;
          attempted = true;
          const frame = wc.mainFrame.framesInSubtree.at(-1)!;
          void frame.executeJavaScript("attempt()").catch(() => {});
        });
        wc.on("render-process-gone", (_event, details) =>
          settle(attempted ? details.reason : new Error("No attempt before " + details.reason)),
        );
      },
    );
    step.waitFor(`${label}: the page's attempt`);
    const result = await started;
    if (result instanceof Error) throw result;
    assert(
      result === "started" || (result === "killed" && (mode === "header" || mode === "all")),
      result,
    );
    assert.equal(await win.webContents.executeJavaScript("1+1"), 2);
    if (result === "started")
      assert.notEqual(wc.getOSProcessId(), win.webContents.getOSProcessId());
    if (
      (mode === "off" || mode === "control") &&
      !probe.includes("hint") &&
      !probe.endsWith("name")
    ) {
      step.waitFor(`${label}: the connection`);
      await ports.received;
      step.waitFor(`${label}: the page to close`);
      await close();
    }
  }
  assert.equal(win.webContents.getURL(), "about:blank");
  assert.equal(BrowserWindow.getAllWindows().length, 1);
  assert(netLog.currentlyLogging, "Network capture stopped early");
  step.waitFor("the network log to end");
  await netLog.stopLogging();
  const log = namesInLog(path);
  for (const { mode, name, ports, label } of attempts) {
    const observed = log.includes(name) || ports.hits.tcp > 0 || ports.hits.udp > 0;
    assert.equal(
      observed,
      mode === "off" || mode === "control",
      `${label}, in the network log: ${log.includes(name)}\n${ports.visits.report()}`,
    );
    ports.close();
  }
  for (const { mode, probe, ports, host, label } of checks) {
    const expected = probe !== "preconnect" && mode === "off";
    if (expected) assert(ports.hits.requests, label);
    else {
      assert.equal(ports.hits.tcp, 0, `${label}\n${ports.visits.report()}`);
      if (host !== address) assert(!log.includes(host), label);
    }
    ports.close();
  }
  watched = [];
  profiles.all.partition.protocol.unhandle(pageScheme);
  await livePageSmoke(step);
  await filmSmoke(step);
  await browserSmoke(win, dns.tcp, step);
  dns.close();
  console.log("Agent page checks passed");
}

function failed(error: unknown) {
  console.error("Agent page checks failed", error);
  noteEnd(app.getPath("userData"), `The check failed: ${String(error)}`);
  for (const visits of watched) console.error(visits.report());
  app.exit(1);
}

watchEnd(app, process, app.getPath("userData"));
app
  .whenReady()
  .then(run)
  .then(() => {
    notePassed(app.getPath("userData"));
    app.exit(0);
  }, failed);

const navigation = new Set(["link", "form", "location", "meta"]);
const requests: Record<string, string> = {
  fetch: "await fetch(url).catch(()=>{})",
  xhr: 'const x=new XMLHttpRequest();x.open("GET",url);await finish(x,()=>x.send())',
  image: "const img=new Image();await finish(img,()=>img.src=url)",
  style:
    'const l=document.createElement("link");l.rel="stylesheet";l.href=url;await finish(l,()=>document.head.append(l))',
  font: 'await new FontFace("test","url("+url+")").load().catch(()=>{})',
  websocket:
    'const ws=new WebSocket(url.replace("http:","ws:"));await new Promise(done=>ws.onerror=ws.onclose=()=>done())',
  events: "const s=new EventSource(url);await new Promise(done=>s.onerror=()=>{s.close();done()})",
  beacon: 'navigator.sendBeacon(url,"probe")',
  preconnect:
    'const l=document.createElement("link");l.rel="preconnect";l.href=url;document.head.append(l)',
  link: 'const a=document.createElement("a");a.href=url;document.body.append(a);let cancelled=false;a.addEventListener("click",event=>cancelled=event.defaultPrevented);a.click();return cancelled',
  form: 'const f=document.createElement("form");f.action=url;f.method="post";document.body.append(f);f.submit()',
  location: "location.href=url",
  meta: 'const m=document.createElement("meta");m.httpEquiv="refresh";m.content="0;url="+url;document.head.append(m)',
};

function requestPage(probe: string, target: string) {
  return `<!doctype html><body>Test<script>window.attempt=async()=>{
    const url=${JSON.stringify(target)};
    const finish=(o,run)=>new Promise(done=>{o.onload=o.onerror=()=>done();run()});
    ${requests[probe]};
    return true;
  }</script>`;
}

async function exercise(wc: WebContents, probe: string, mode: string, url: string) {
  const program = "window.attempt()";
  if (!navigation.has(probe)) {
    assert(await wc.executeJavaScript(program), "The page request did not complete");
    return;
  }
  const end = new Promise<void>((resolve) => {
    wc.once("did-fail-load", () => resolve());
    wc.once("did-navigate", () => resolve());
    wc.once("will-navigate", (event) => {
      if (event.defaultPrevented) resolve();
    });
    wc.once("will-frame-navigate", (event) => {
      if (event.defaultPrevented) resolve();
    });
    wc.on("console-message", (event) => {
      if (event.message.includes("form-action") || event.message.includes("sandboxed")) resolve();
    });
  });
  if (mode === "all" && probe === "link") {
    assert.equal(await wc.executeJavaScript(program), true, "The link click was cancelled");
    assert.equal(wc.getURL(), url);
  } else {
    void wc.executeJavaScript(program).catch(() => {});
    await end;
  }
}

async function capabilities(
  show: Show,
  profile: Profile,
  mode: "off" | "all" | "csp" | "handlers",
  file: string,
  allowPopups: boolean,
) {
  let opened = 0,
    downloaded = 0;
  const { partition } = profile;
  const deny = (e: Electron.Event) => {
    if (mode === "handlers") assert(e.defaultPrevented, "The download was not prevented");
    downloaded++;
    e.preventDefault();
  };
  partition.on("will-download", deny);
  const isolated = "!window.process && !window.require && !window.whaleshark && !window.opener";
  let settle!: (isolated: boolean) => void;
  const frame = new Promise<boolean>((resolve) => {
    settle = resolve;
  });
  const { wc, loaded, close } = await testPage(
    show,
    profile,
    mode === "handlers" ? "all" : mode,
    '<body><iframe srcdoc="<script>console.log((' +
      isolated +
      ")?'isolated':'exposed')</script>\"></iframe></body>",
    (wc) => {
      if (mode !== "handlers")
        wc.setWindowOpenHandler(() => {
          opened++;
          return { action: "deny" };
        });
      wc.on("console-message", ({ message }) => {
        if (message === "isolated" || message === "exposed") settle(message === "isolated");
      });
    },
    allowPopups,
  );
  await loaded;
  assert(await frame, "The child frame was not isolated");
  assert(await wc.executeJavaScript(isolated), "The page was not isolated");
  assert.equal(
    await wc.executeJavaScript(`fetch(${JSON.stringify(file)}).then(()=>true,()=>false)`),
    false,
  );
  assert(
    await wc.executeJavaScript(
      `!isSecureContext && !navigator.serviceWorker && !window.WebTransport && !navigator.mediaDevices && !navigator.clipboard && !navigator.bluetooth && !navigator.usb && !navigator.hid && !navigator.serial`,
    ),
    "The page exposed a restricted browser capability",
  );
  const ready = mode === "off" || mode === "handlers" ? once(partition, "will-download") : null;
  const storage: unknown = await wc.executeJavaScript(
    `(async()=>{
    window.open("about:blank");
    const a=document.createElement("a");
    a.href="data:text/plain,test";
    a.download="test.txt";
    document.body.append(a);
    a.click();
    let local=false,index=false;
    try {localStorage.key="value";local=localStorage.key==="value"} catch{}
    try {const db=indexedDB.open("test");index=await new Promise(done=>{db.onsuccess=()=>done(true);db.onerror=()=>done(false)})} catch{}
    return [local,index];
  })()`,
    true,
  );
  if (ready) await ready;

  assert.deepEqual(storage, [!!ready, !!ready]);
  assert.equal(opened, Number(mode === "off" && allowPopups));
  assert.equal(downloaded, Number(!!ready));
  assert.equal(BrowserWindow.getAllWindows().length, 1);
  partition.off("will-download", deny);
  await close();
}
