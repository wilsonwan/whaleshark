import { clean } from "./views";
import { app, netLog, session, type BrowserWindow } from "electron";
import { strict as assert } from "node:assert";
import { createHash, randomBytes, X509Certificate } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { once } from "node:events";
import { createServer } from "node:http";
import { createSecureServer } from "node:http2";
import type { Server } from "node:net";
import { join } from "node:path";
import { isolatedView, restrictPageSession } from "../page-view";
import { namesInLog, logLimit } from "../page-log";
import { placeView } from "../view-placement";
import { destination } from "./address";
import { pin, requests, sink, guard, keepDocument } from "./network";

async function listen(server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const info = server.address();
  assert(info && typeof info !== "string");
  return "127.0.0.1:" + info.port;
}

function fixture() {
  const home = app.getPath("home");
  const key = join(home, "test-key");
  const cert = join(home, "test-crt");
  execFileSync(
    "openssl",
    [
      "req",
      "-new",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      key,
      "-out",
      cert,
      "-days",
      "1",
      "-subj",
      "/CN=127.0.0.1",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
    ],
    { stdio: "ignore" },
  );
  return { key: readFileSync(key), cert: readFileSync(cert) };
}

export async function browserSmoke(win: BrowserWindow) {
  const proxy = await sink();
  const tls = fixture();
  const fingerprint = new X509Certificate(tls.cert).fingerprint256;
  const log = join(app.getPath("home"), "logs", "browser.json");
  await netLog.startLogging(log, { captureMode: "everything", maxFileSize: logLimit });
  const names: string[] = [];

  let hits = 0;
  const target = createServer((_req, res) => res.end("ok"));
  target.on("connection", (socket) => {
    hits++;
    socket.on("error", () => {});
    socket.destroy();
  });
  const other = await listen(target);
  const hints = createSecureServer(tls, (req, res) => {
    const [, source, rel, host] = req.url.split("/");
    const url = "https://" + host;
    const link = "<" + url + ">; rel=" + rel + (rel === "preload" ? "; as=script" : "");
    if (source === "early") res.stream.additionalHeaders({ ":status": 103, link });
    if (source === "header") res.setHeader("Link", link);
    res.setHeader("Content-Type", "text/html");
    res.end(
      "<!doctype html><body>" +
        (source === "html" ? '<link rel="' + rel + '" as="script" href="' + url + '">' : ""),
    );
  });
  const secure = "https://" + (await listen(hints));
  for (const guarded of [false, true]) {
    const p = session.fromPartition(randomBytes(16).toString("hex"), { cache: false });
    p.setCertificateVerifyProc((req, done) =>
      done(
        req.hostname === "127.0.0.1" &&
          new X509Certificate(req.certificate.data).fingerprint256 === fingerprint
          ? 0
          : -2,
      ),
    );
    if (guarded) {
      await pin(p, secure, proxy.port);
      restrictPageSession(p);
      requests(
        p,
        secure,
        () => true,
        () => {},
      );
    } else await p.setProxy({ mode: "direct" });
    const view = isolatedView(p);
    const wc = view.webContents;
    win.contentView.addChildView(view);
    if (guarded)
      guard(
        wc,
        (url) => destination(url, secure),
        () => {},
      );
    for (const source of ["early", "header", "html"])
      for (const rel of ["preconnect", "preload", "dns-prefetch"])
        for (const named of [false, true]) {
          if (!guarded && (source !== "early" || rel === "dns-prefetch")) continue;
          const name = randomBytes(8).toString("hex") + ".listener.test";
          const host = named ? other.replace("127.0.0.1", name) : other;
          if (guarded) names.push(name);
          const seen = guarded ? undefined : once(target, "connection");
          await wc.loadURL(secure + "/" + source + "/" + rel + "/" + host);
          if (seen) await seen;
          if (guarded) assert.equal(hits, 0, source + " " + rel);
        }
    win.contentView.removeChildView(view);
    wc.close({ waitForBeforeUnload: false });
    await p.closeAllConnections();
    if (!guarded) {
      assert(hits);
      hits = 0;
    }
  }
  const source = createServer((req, res) => {
    if (req.url === "/redirect") {
      res.writeHead(302, { Location: "http://" + other });
      return res.end();
    }
    if (req.url === "/file") res.setHeader("Content-Disposition", "attachment; filename=test.txt");
    res.setHeader("Content-Type", "text/html");
    res.end("<!doctype html><body>Fixture");
  });
  const origin = "http://" + (await listen(source));
  source.on("upgrade", (req, socket) => {
    const accept = createHash("sha1")
      .update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
      .digest("base64");
    socket.on("error", () => {});
    socket.end(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " +
        accept +
        "\r\n\r\n\x81\x02ok",
      "latin1",
    );
  });
  const p = session.fromPartition(randomBytes(16).toString("hex"), { cache: false });
  await pin(p, origin, proxy.port);
  restrictPageSession(p);
  let blocks = 0;
  requests(
    p,
    origin,
    () => true,
    () => blocks++,
  );
  const view = isolatedView(p);
  const wc = view.webContents;
  guard(
    wc,
    (url) => destination(url, origin),
    () => blocks++,
  );
  let keys = 0;
  const placed = placeView(
    win,
    view,
    () => [{ key: "k", ctrl: true, alt: false, shift: false }],
    () => keys++,
  );
  await wc.loadURL(origin + "/");
  placed.place({ x: 0, y: 0, width: 100, height: 100 });
  placed.focus();
  assert.equal(
    await wc.executeJavaScript(`new Promise(resolve=>{
 const ws=new WebSocket(location.origin.replace('http','ws'))
 ws.onmessage=e=>resolve(e.data);ws.onerror=()=>resolve(false)
 })`),
    "ok",
  );
  keepDocument(wc, () => blocks++);
  const download = once(p, "will-download");
  assert(
    await wc.executeJavaScript(
      `(async()=>{
 if(window.require||window.process||window.whaleshark||window.opener||open('/'))return false
 dispatchEvent(new KeyboardEvent('keydown',{key:'k',ctrlKey:true}))
 const url="http://${other}/"
 for(const tag of ['iframe','img','script']){
 const el=document.createElement(tag)
 el.src=url
 await new Promise(done=>{el.onload=el.onerror=()=>done();document.body.append(el)})
 }
 const form=document.createElement('form');form.action=url;document.body.append(form);form.submit()
 navigator.sendBeacon(url,'test')
 try{new Worker(url)}catch{}
 try{await navigator.serviceWorker.register('/worker');return false}catch{}
 for(const dest of [url,'/redirect'])if(await fetch(dest).then(()=>true,()=>false))return false
 const a=document.createElement('a');a.download="test.txt";a.href='/file';document.body.append(a);a.click()
 return true
 })()`,
      true,
    ),
  );
  assert((await download)[0].defaultPrevented);
  assert(await wc.executeJavaScript("fetch('/test').then(r=>r.ok,()=>false)"));
  await wc.executeJavaScript(`location.href="http://${other}/";true`);
  await wc.executeJavaScript("fetch('/done').then(r=>r.ok)");
  assert(blocks);
  assert.equal(keys, 0);
  assert.equal(wc.getURL(), origin + "/");
  assert.equal(win.webContents.getURL(), "about:blank");
  assert.equal(hits, 0);
  assert(
    await wc.executeJavaScript(`(async()=>{
 document.cookie="fixture=one"
 localStorage.fixture="one"
 await caches.open("fixture")
 return document.cookie==="fixture=one" && localStorage.fixture==="one" && await caches.has("fixture")
 })()`),
  );
  const rtc = `(async()=>{
 const pc=window.pc=new RTCPeerConnection({iceServers:[{urls:"turn:${other}?transport=tcp",username:"test",credential:"test"}]})
 pc.createDataChannel("test")
 const end=new Promise(resolve=>pc.onicegatheringstatechange=()=>{if(pc.iceGatheringState==="complete")resolve(true)})
 await pc.setLocalDescription(await pc.createOffer())
 return end
 })()`;
  const control = isolatedView(session.fromPartition(randomBytes(16).toString("hex")));
  control.webContents.setWebRTCIPHandlingPolicy("default");
  await control.webContents.loadURL(origin + "/");
  assert.equal(hits, 0);
  const received = once(target, "connection");
  await control.webContents.executeJavaScript(rtc);
  await received;
  control.webContents.close({ waitForBeforeUnload: false });
  hits = 0;
  const headerPartition = session.fromPartition(randomBytes(16).toString("hex"));
  await headerPartition.setProxy({ mode: "direct" });
  headerPartition.webRequest.onHeadersReceived((details, done) =>
    done({
      responseHeaders: {
        ...details.responseHeaders,
        "Connection-Allowlist": ["(response-origin)"],
      },
    }),
  );
  const header = isolatedView(headerPartition);
  header.webContents.setWebRTCIPHandlingPolicy("default");
  await header.webContents.loadURL(origin + "/");
  for (const page of [header.webContents, wc]) {
    await Promise.race([page.executeJavaScript(rtc), once(page, "render-process-gone")]);
    assert.equal(hits, 0);
  }
  header.webContents.close({ waitForBeforeUnload: false });
  assert.equal(hits, 0);
  const destroyed = once(wc, "destroyed");
  placed.end();
  await destroyed;
  await clean(p);
  assert.equal((await p.cookies.get({})).length, 0);
  await pin(p, origin, proxy.port);
  requests(
    p,
    origin,
    () => true,
    () => {},
  );
  const next = isolatedView(p);
  await next.webContents.loadURL(origin + "/");
  assert(
    await next.webContents.executeJavaScript(
      `(async()=>!document.cookie&&!localStorage.length&&!(await caches.has("fixture")))()`,
    ),
  );
  next.webContents.close({ waitForBeforeUnload: false });
  assert.equal(hits, 0);

  await netLog.stopLogging();
  const lookups = namesInLog(log);
  for (const name of names) assert(!lookups.includes(name));
  for (const server of [target, source, hints]) server.close();
  proxy.close();
}
