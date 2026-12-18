import { checkPageFocus, reportPageFailure } from "./page-smoke-checks";
import { browserSmoke } from "./browser/smoke";
import { placeView } from "./view-placement";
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
import { waitForEmptyDownloads } from "./smoke-page";
import {
  pageResponse,
  pageView,
  preparePages,
  restrictPageSession,
  registerPageScheme,
  servePages,
  setPageProxy,
  suppressLinks,
} from "./page-view";

const address = "127.0.0.1";

registerPageScheme();

async function listen(http = false) {
  let seen!: () => void;
  const received = new Promise<void>((resolve) => {
    seen = resolve;
  });
  const tcp = createServer((socket) => {
    hits.tcp++;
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
    else socket.destroy();
  });
  const udp = createSocket("udp4");
  const hits = { tcp: 0, udp: 0, requests: 0 };
  udp.on("message", () => {
    hits.udp++;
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
    return (
      '<link rel="dns-prefetch" href="//' + name + '"><script>console.log("attempted")</script>'
    );
  if (probe === "dynamic-hint")
    return (
      '<script>document.head.append(Object.assign(document.createElement("link"),{rel:"dns-prefetch",href:"//' +
      name +
      '"}));console.log("attempted")</script>'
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
    (async()=>{
      console.log("attempted");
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
    })().catch(e=>console.log("failed "+e))
  </script>`;
  return child
    ? '<iframe srcdoc="' + script.replaceAll("&", "&amp;").replaceAll('"', "&quot;") + '"></iframe>'
    : script;
}

type Profile = Awaited<ReturnType<typeof preparePages>>;
function testView(profile: Profile, mode: string, win: BrowserWindow) {
  const { partition } = profile;
  assert.deepEqual(partition.getPreloadScripts(), []);
  const view = pageView(partition);
  const wc = view.webContents;
  if (mode !== "all") {
    wc.setWebRTCIPHandlingPolicy("default");
    if (mode !== "navigation") {
      wc.removeAllListeners("will-frame-navigate");
      wc.removeAllListeners("will-navigate");
      wc.removeAllListeners("will-redirect");
    }
  }
  win.contentView.addChildView(view);
  return {
    wc,
    close: () => {
      win.contentView.removeChildView(view);
      wc.close({ waitForBeforeUnload: false });
    },
  };
}

async function run() {
  const home = app.getPath("home");
  assert.equal(app.getPath("userData"), join(home, "profile"));
  app.setPath("downloads", join(home, "downloads"));
  app.setAppLogsPath(join(home, "logs"));
  const dns = await listen();
  prepareResolver(app, dns.tcp);
  const profiles = {
    all: await preparePages(),
    off: await controlSession("off"),
    header: await controlSession("header"),
    control: await controlSession("control"),
  };
  await dns.received;
  const attempts = [];
  for (const mode of ["off", "header", "all", "control"] as const) {
    for (const probe of cases)
      for (const child of probe.includes("hint") ? [false] : [false, true]) {
        const name = randomUUID() + ".test";
        attempts.push({ mode, probe, child, name, ports: await listen() });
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
        checks.push({ mode, probe, ports, host });
      }
    }
  }
  const path = join(home, "logs", "net.json");
  await netLog.startLogging(path, { captureMode: "everything", maxFileSize: logLimit });
  const win = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  await win.loadURL("about:blank");
  const file = join(home, "data", "test.txt");
  await writeFile(file, "test");
  for (const mode of ["off", "all", "csp", "handlers"] as const) {
    await capabilities(win, guards[mode], mode, pathToFileURL(file).href);
  }
  await responsiveness(win, profiles.all);
  await waitForEmptyDownloads(() => readdirSync(join(home, "downloads")));
  for (const { mode, probe, ports, host } of checks) {
    const { wc, close } = testView(guards[mode], mode, win);
    const target = "http://" + host + ":" + ports.tcp + "/";
    const { url } = guards[mode].serve(requestPage(probe, target));
    await wc.loadURL(url);
    if (mode === "all") await suppressLinks(wc);
    const preconnect =
      probe === "preconnect" && mode === "off" ? once(wc.session, "preconnect") : null;
    await exercise(wc, probe, mode, url);
    if (preconnect) assert.equal((await preconnect)[1], target);
    if (mode === "off" && probe !== "preconnect") await ports.received;
    close();
  }
  for (const { mode, probe, child, name, ports } of attempts) {
    const { serve } = profiles[mode];
    const { wc, close } = testView(profiles[mode], mode, win);
    const { url } = serve(fixture(probe, name, ports, child));
    let attempted = false;
    const started = new Promise<string>((resolve, reject) => {
      wc.on("console-message", (details) => {
        if (details.message === "attempted") {
          attempted = true;
          if (probe.includes("hint")) resolve("started");
        } else if (details.message === "started") resolve("started");
        else if (details.message.startsWith("failed ")) resolve(details.message);
      });
      wc.on("render-process-gone", (_event, details) =>
        attempted
          ? resolve(details.reason)
          : reject(new Error("No attempt before " + details.reason)),
      );
    });
    void wc.loadURL(url).catch(() => {});
    const result = await started;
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
      await ports.received;
      close();
    }
  }
  assert.equal(win.webContents.getURL(), "about:blank");
  assert.equal(BrowserWindow.getAllWindows().length, 1);
  assert(netLog.currentlyLogging, "Network capture stopped early");
  await netLog.stopLogging();
  const log = namesInLog(path);
  for (const { mode, probe, child, name, ports } of attempts) {
    const observed = log.includes(name) || ports.hits.tcp > 0 || ports.hits.udp > 0;
    assert.equal(
      observed,
      mode === "off" || mode === "control",
      [mode, probe, child ? "frame" : "top"].join(" "),
    );
    ports.close();
  }
  for (const { mode, probe, ports, host } of checks) {
    const expected = probe !== "preconnect" && mode === "off";
    const label = [mode, probe, host].join(" ");
    if (expected) assert(ports.hits.requests, label);
    else {
      assert.equal(ports.hits.tcp, 0, label);
      if (host !== address) assert(!log.includes(host), label);
    }
    ports.close();
  }
  await browserSmoke(win, dns.tcp);
  dns.close();
  console.log("Agent page checks passed");
}

app
  .whenReady()
  .then(run)
  .then(
    () => app.exit(0),
    (error: unknown) => {
      reportPageFailure(error);
      app.exit(1);
    },
  );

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
  win: BrowserWindow,
  profile: Profile,
  mode: "off" | "all" | "csp" | "handlers",
  file: string,
) {
  const { wc, close } = testView(profile, mode === "handlers" ? "all" : mode, win);
  let opened = 0,
    downloaded = 0;
  const partition = wc.session;
  const deny = (e: Electron.Event) => {
    if (mode === "handlers") assert(e.defaultPrevented, "The download was not prevented");
    downloaded++;
    e.preventDefault();
  };
  partition.on("will-download", deny);
  if (mode !== "handlers")
    wc.setWindowOpenHandler(() => {
      opened++;
      return { action: "deny" };
    });
  const isolated = "!window.process && !window.require && !window.whaleshark && !window.opener";
  const { url } = profile.serve(
    '<body><iframe srcdoc="<script>console.log((' +
      isolated +
      ")?'isolated':'exposed')</script>\"></iframe></body>",
  );
  const frame = new Promise<boolean>((resolve) =>
    wc.on("console-message", (e) => {
      if (e.message === "isolated" || e.message === "exposed") resolve(e.message === "isolated");
    }),
  );
  await wc.loadURL(url);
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
  assert.equal(opened, Number(mode === "off"));
  assert.equal(downloaded, Number(!!ready));
  assert.equal(BrowserWindow.getAllWindows().length, 1);
  partition.off("will-download", deny);
  close();
}

async function responsiveness(win: BrowserWindow, profile: Profile) {
  const view = pageView(profile.partition);
  const wc = view.webContents;
  const events: (number | "escape")[] = [];
  const placed = placeView(
    win,
    view,
    () => [{ key: "k", ctrl: true, alt: false, shift: false }],
    (key) => events.push(key),
  );
  await wc.loadURL(
    profile.serve(
      "<body><script>window.keys=[];window.onkeydown=e=>keys.push(e.key)</script></body>",
    ).url,
  );
  placed.place({ x: 0, y: 0, width: 100, height: 100 });

  placed.focus();
  await checkPageFocus(wc);
  await wc.executeJavaScript(
    'dispatchEvent(new KeyboardEvent("keydown",{key:"k",ctrlKey:true}));keys=[]',
  );
  assert.deepEqual(events, []);
  wc.sendInputEvent({ type: "keyDown", keyCode: "K", modifiers: ["control"] });
  wc.sendInputEvent({ type: "keyDown", keyCode: "A" });
  await wc.executeJavaScript(
    "new Promise(done=>keys.length?done():addEventListener('keydown',()=>done(),{once:true}))",
  );
  assert.deepEqual(events, [0]);
  assert.deepEqual(await wc.executeJavaScript("keys"), ["a"]);
  assert.notEqual(wc.getOSProcessId(), win.webContents.getOSProcessId());
  const looping = new Promise<void>((resolve) =>
    wc.on("console-message", (e) => {
      if (e.message === "loop") resolve();
    }),
  );
  void wc.executeJavaScript('console.log("loop");while(true){}').catch(() => {});
  await looping;
  assert.equal(await win.webContents.executeJavaScript("1+1"), 2);
  placed.end();
}
