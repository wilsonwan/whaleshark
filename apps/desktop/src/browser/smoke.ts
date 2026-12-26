import type { BrowserActInput } from "@whaleshark/protocol";
import { readPage, perform, settled } from "./reader";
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
import { createServer as createListener } from "node:https";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { isolatedView, restrictPageSession } from "../page-view";
import { prepareResolver } from "../page-test-resolver";
import { namesInLog, logLimit } from "../page-log";
import { placeView } from "../view-placement";
import { observeDnsQuery, checkDnsLog } from "./smoke-dns";
import { destination } from "./address";
import { pin, requests, sink, guard, keepDocument } from "./network";
import type { SmokeSteps } from "../smoke-timing";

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

const hintMs = 500;
const controlMs = 10_000;

/**
  Loads an unguarded page until its hint has got out. Chromium loses a few of the hints in a Link
  header, when the page they come with takes over a frame.
*/
async function untilSeen(hint: string, seen: Promise<unknown>, load: () => Promise<void>) {
  const end = Date.now() + controlMs;
  const out = seen.then(() => true);
  while (Date.now() < end) {
    await load();
    if (await Promise.race([out, setTimeout(hintMs, false)])) return;
  }
  throw new Error(`No ${hint} hint got out without a guard`);
}

async function dnsControl(
  source: string,
  name: string,
  log: string,
  resolver: number,
  tls: ReturnType<typeof fixture>,
  load: () => Promise<void>,
) {
  // Changing the resolver also triggers Chromium's own DNS probes.
  const listener = createListener(tls, (req, res) => {
    if (req.method === "POST" && req.url === "/dns-query")
      observeDnsQuery(req, name, () => listener.emit("matched"));
    req.on("end", () => res.writeHead(404, { Connection: "close" }).end());
    req.resume();
  });
  const address = await listen(listener);
  try {
    prepareResolver(app, Number(address.split(":")[1]));
    await netLog.startLogging(log, { captureMode: "everything", maxFileSize: logLimit });
    try {
      await untilSeen(source + " dns-prefetch", once(listener, "matched"), load);
    } finally {
      await netLog.stopLogging();
    }
    checkDnsLog(
      namesInLog(log),
      name,
      true,
      `Expected DNS control lookup for ${source} dns-prefetch`,
    );
  } finally {
    prepareResolver(app, resolver);
    listener.close();
  }
}

export async function browserSmoke(win: BrowserWindow, resolver: number, step: SmokeSteps) {
  step("Browser hints");
  step.waitFor("the listeners");
  const proxy = await sink();
  const tls = fixture();
  const fingerprint = new X509Certificate(tls.cert).fingerprint256;
  const log = join(app.getPath("home"), "logs", "browser.json");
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
    const answer = () => {
      if (source === "header") res.setHeader("Link", link);
      res.setHeader("X-DNS-Prefetch-Control", "on");
      res.setHeader("Content-Type", "text/html");
      res.end(
        "<!doctype html><body>" +
          (source === "html" ? '<link rel="' + rel + '" as="script" href="' + url + '">' : ""),
      );
    };
    if (source !== "early") return answer();
    // Chromium drops an early hint that arrives before it has finished sending the request.
    res.stream.session?.ping((error) => {
      if (error) return;
      res.stream.additionalHeaders({ ":status": 103, link });
      answer();
    });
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
      await netLog.startLogging(log, { captureMode: "everything", maxFileSize: logLimit });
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
          const dns = rel === "dns-prefetch";
          const name = randomBytes(8).toString("hex") + (dns ? ".test" : ".listener.test");
          const host = named ? other.replace("127.0.0.1", name) : other;
          const url = secure + "/" + source + "/" + rel + "/" + host;
          step.waitFor(
            `the ${rel} hint of ${source} to ${named ? "a name" : "an address"}, ${guarded ? "guarded" : "unguarded"}`,
          );
          if (guarded) names.push(name);
          else if (dns && named && source !== "early") {
            await dnsControl(source, name, log, resolver, tls, () => wc.loadURL(url));
            continue;
          }
          // Electron delegates ordinary preconnect hints to the embedder. Only
          // Early Hints preconnects open sockets without embedder intervention.
          const delegated = source !== "early" && rel === "preconnect";
          const seen =
            guarded || dns
              ? undefined
              : delegated
                ? new Promise<void>((resolve) => {
                    function onHint(_event: Electron.Event, url: string) {
                      if (url !== "https://" + host + "/") return;
                      p.off("preconnect", onHint);
                      resolve();
                    }
                    p.on("preconnect", onHint);
                  })
                : once(target, "connection");
          const load = () => wc.loadURL(url);
          if (seen) await untilSeen(source + " " + rel, seen, load);
          else await load();
          if (guarded) assert.equal(hits, 0, source + " " + rel);
        }
    win.contentView.removeChildView(view);
    wc.close({ waitForBeforeUnload: false });
    step.waitFor("the connections to close");
    await p.closeAllConnections();
    if (!guarded) {
      assert(hits);
      hits = 0;
    }
  }
  step("Browser reading");
  const source = createServer((req, res) => {
    if (req.url?.startsWith("/silent?")) return req.socket.destroy();

    if (req.url === "/worker") {
      res.setHeader("Content-Type", "application/javascript");
      return res.end('if(!self.registration) self.postMessage("running")');
    }
    if (req.url === "/redirect") {
      res.writeHead(302, { Location: "http://" + other });
      return res.end();
    }
    if (req.url === "/file") res.setHeader("Content-Disposition", "attachment; filename=test.txt");
    res.setHeader("Content-Type", "text/html");
    res.end("<!doctype html><body>Fixture");
  });
  step.waitFor("the site and its proxy");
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
  step.waitFor("the page to load");
  await wc.loadURL(origin + "/?private#fragment");
  await wc.executeJavaScript(`
    document.title = '🦈'.repeat(121)
    document.body.innerHTML = '<p>visible</p><input type=password value=private><input type=file><textarea>private</textarea><select><option>private</option></select><span inert>private</span><span contenteditable>private</span><span hidden>private</span><div style="display:none">private</div><span style="opacity:0">private</span><span style="visibility:hidden">private</span><div data-secret>private</div><style>/*private*/</style><script>private</script><iframe srcdoc="private"></iframe>'
    Element.prototype.matches = () => false
    window.getComputedStyle = () => ({display:'none'})
    Text.prototype.substringData = () => 'private'
    true
  `);
  step.waitFor("the visible text");
  const first = await readPage(wc, 0);
  assert.equal(first.text, "visible");
  assert.equal(first.url, origin + "/");
  assert.equal(first.title, "🦈".repeat(120));
  assert.equal(first.next, null);
  assert(!first.truncated);
  await wc.executeJavaScript(`
    document.body.innerHTML = '<p>shown</p><div style="clip-path:inset(100%)"><span>path</span></div><div style="overflow:hidden;height:0"><span>clipped</span></div><div style="color:transparent">transparent</div><div style="position:fixed;left:-10000px">outside</div><div style="position:absolute;clip:rect(0,0,0,0)">legacy</div><div style="opacity:0"><span>faded</span></div>'
    true
  `);
  step.waitFor("the painted text");
  const painted = await readPage(wc, 0);
  await wc.executeJavaScript(`document.body.textContent = ' '.repeat(5000) + 'later'; true`);
  step.waitFor("the text after spaces");
  const spaced = await readPage(wc, 0);
  await wc.executeJavaScript(`
    document.body.innerHTML = '<div id="host"><span slot="last">last</span><span>middle</span><span slot="unused">unused</span></div>'
    document.getElementById('host').attachShadow({mode:'open'}).innerHTML =
      '<p>first</p><slot>fallback</slot><p>then</p><slot name="last"></slot><p><slot name="empty">end</slot></p>'
    true
  `);
  step.waitFor("the composed text");
  const composed = await readPage(wc, 0);
  assert.deepEqual(
    [painted.text, spaced.text, composed.text],
    ["shown", "later", "first middle then last end"],
  );
  assert(!spaced.truncated && !composed.truncated);
  await wc.executeJavaScript(`document.body.textContent = '🦈"'.repeat(6000); true`);
  step.waitFor("the escaped text");
  const escaped = await readPage(wc, 0);
  assert(Buffer.byteLength(JSON.stringify(escaped)) <= 8192);
  assert(escaped.truncated && escaped.next && escaped.next === Array.from(escaped.text).length);
  const second = await readPage(wc, escaped.next);
  assert.equal(
    escaped.text + second.text,
    '🦈"'.repeat(6000).slice(0, escaped.text.length + second.text.length),
  );
  await wc.executeJavaScript(`document.body.textContent = 'a'.repeat(1048577); true`);
  step.waitFor("the huge text");
  const huge = await readPage(wc, 0);
  assert.equal(huge.text.length, 6000);
  assert.equal(huge.next, 6000);
  const tail = await readPage(wc, 1048575);
  assert(tail.text === "a" && tail.truncated && tail.next === null);
  await wc.executeJavaScript(`
    document.body.replaceChildren()
    let branch = document.body
    for(let i=0;i<5000;i++) branch = branch.appendChild(document.createElement('span'))
    branch.textContent = "private"
    true
  `);
  step.waitFor("the deep text");
  const deep = await readPage(wc, 0);
  assert(deep.truncated && deep.next === null && !deep.text);
  const consent = new AbortController();
  const reading = readPage(wc, 0, consent.signal);
  consent.abort();
  step.waitFor("a cancelled reading to end");
  await assert.rejects(reading, { name: "AbortError" });
  step.waitFor("a reading to notice that the page changed");
  const navigating = wc.executeJavaScript("history.pushState({}, '', '/next')");
  await Promise.all([navigating, assert.rejects(readPage(wc, 0), /Document changed/)]);
  await wc.loadURL(origin + "/");
  placed.place({ x: 0, y: 0, width: 100, height: 100 });
  step("Browser actions");
  step.waitFor("the actions on the page");
  await drive(wc);
  step("Browser limits");
  await wc.loadURL(origin + "/");
  step.waitFor("the page's WebSocket");
  placed.focus();
  assert.equal(
    await wc.executeJavaScript(`new Promise(resolve=>{
 const ws=new WebSocket(location.origin.replace('http','ws'))
 ws.onmessage=e=>resolve(e.data);ws.onerror=()=>resolve(false)
 })`),
    "ok",
  );
  const worker = `new Promise(resolve=>{
    try{
      const worker=new Worker("/worker")
      worker.onmessage=e=>{worker.terminate();resolve(e.data==="running")}
      worker.onerror=()=>resolve(false)
    }catch{resolve(false)}
  })`;
  const serviceWorker = `navigator.serviceWorker.register('/worker').then(async registration=>{await registration.unregister();return true},()=>false)`;
  const plain = isolatedView(session.fromPartition(randomBytes(16).toString("hex")));
  step.waitFor("an unguarded page to load");
  await plain.webContents.loadURL(origin + "/");
  for (const check of [worker, serviceWorker]) {
    step.waitFor("a worker in both pages");
    assert.equal(await plain.webContents.executeJavaScript(check), true);
    assert.equal(await wc.executeJavaScript(check), false);
  }
  plain.webContents.close({ waitForBeforeUnload: false });
  keepDocument(wc, () => {
    blocks++;
    return true;
  });
  step.waitFor("the page's attempts to leave and its download");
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

 for(const dest of [url,'/redirect'])if(await fetch(dest).then(()=>true,()=>false))return false
 const a=document.createElement('a');a.download="test.txt";a.href='/file';document.body.append(a);a.click()
 return true
 })()`,
      true,
    ),
  );
  const event: unknown = (await download)[0];
  assert(
    event && typeof event === "object" && "defaultPrevented" in event && event.defaultPrevented,
  );
  assert(await wc.executeJavaScript("fetch('/test').then(r=>r.ok,()=>false)"));
  blocks = 0;
  step.waitFor("the page's change of address");
  await wc.loadURL(origin + "/#hash");
  await wc.executeJavaScript(`location.href="http://${other}/";true`);
  await wc.executeJavaScript("fetch('/done').then(r=>r.ok)");
  assert(blocks);
  assert.equal(keys, 0);
  assert.equal(wc.getURL(), origin + "/#hash");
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
  step.waitFor("an unguarded page's peer connection");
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
  step.waitFor("the page with a header to load");
  await header.webContents.loadURL(origin + "/");
  for (const page of [header.webContents, wc]) {
    step.waitFor(
      `the peer connection of the ${page === wc ? "guarded page" : "page with a header"}`,
    );
    await Promise.race([page.executeJavaScript(rtc), once(page, "render-process-gone")]);
    assert.equal(hits, 0);
  }
  header.webContents.close({ waitForBeforeUnload: false });
  assert.equal(hits, 0);
  step("End of the browser");
  step.waitFor("the page to be destroyed");
  const destroyed = once(wc, "destroyed");
  placed.end();
  await destroyed;
  step.waitFor("the page's data to be removed");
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
  step.waitFor("the next page to load");
  await next.webContents.loadURL(origin + "/");
  assert(
    await next.webContents.executeJavaScript(
      `(async()=>!document.cookie&&!localStorage.length&&!(await caches.has("fixture")))()`,
    ),
  );
  next.webContents.close({ waitForBeforeUnload: false });
  assert.equal(hits, 0);

  await netLog.stopLogging();
  step.waitFor("the pages that fail to load");
  await quietFailures(win, p, origin);
  const lookups = namesInLog(log);
  for (const name of names) checkDnsLog(lookups, name, false);
  for (const server of [target, source, hints]) server.close();
  proxy.close();
}

async function quietFailures(win: BrowserWindow, p: Electron.Session, origin: string) {
  const outputs: boolean[] = [];
  for (const fromPage of [false, true]) {
    const view = isolatedView(p);
    const wc = view.webContents;
    // Electron destroys the page of a view that nothing holds, even while it loads.
    win.contentView.addChildView(view);
    guard(
      wc,
      (url) => destination(url, origin),
      () => {},
    );
    await wc.loadURL(origin + "/");
    const write = Reflect.get(process.stderr, "write");
    const out = Reflect.get(process.stdout, "write");
    let printed = false;
    try {
      process.stderr.write = process.stdout.write = () => {
        printed = true;
        return true;
      };
      const failed = once(wc, "did-fail-load");
      if (fromPage)
        void wc.executeJavaScript("location.href='/silent?fixture=page';true").catch(() => {});
      else void wc.loadURL(origin + "/silent?fixture=toolbar").catch(() => {});
      const args: unknown[] = await failed;
      const [, , , url, main] = args;
      assert(main && typeof url === "string" && url.startsWith(origin + "/silent?"));
      await new Promise<void>((resolve) => setImmediate(resolve));
      outputs.push(printed);
    } finally {
      process.stderr.write = write;
      process.stdout.write = out;
      win.contentView.removeChildView(view);
      wc.close({ waitForBeforeUnload: false });
    }
  }
  assert.deepEqual(outputs, [false, false], "Failed toolbar and page loads must be silent");
}

async function drive(wc: Electron.WebContents) {
  const document = randomBytes(16).toString("hex");
  const outline = async (from = 0) => {
    const page = await readPage(wc, from, undefined, "outline", document);
    assert(page.part === "outline");
    assert(Buffer.byteLength(JSON.stringify(page)) <= 8192);
    assert.equal(page.document, document);
    return page;
  };
  await wc.executeJavaScript(`
    document.body.innerHTML='<h2>Title</h2><label for="t">Entry</label><input id="t" style="width:60px"><button id="go">Go</button><select id="s"><option>First</option><option>Next</option><option>Same</option><option>Same</option><option disabled>Disabled</option></select><input id="check" type=checkbox><input type=password id="pass"><input id="file" type=file><input autocomplete="one-time-code"><input autocomplete="cc-number"><textarea style="width:60px">private</textarea><button disabled>Off</button><span hidden>private</span><div style="height:200vh"></div>'
    window.clicked=0
    window.chosen=false
    window.picker=false
    window.gesture=false
    window.pasted=false
    document.addEventListener("paste",()=>window.pasted=true)
    document.getElementById("file").addEventListener("change",()=>window.picker=true)
    document.getElementById("s").onchange=()=>window.chosen=true
    const tryPicker=document.getElementById("file").click.bind(document.getElementById("file"))
    document.getElementById("go").onclick=()=>{
      window.clicked++
      window.gesture=navigator.userActivation.isActive
      tryPicker()
      dispatchEvent(new KeyboardEvent("keydown",{key:"k",ctrlKey:true}))
      window.popup=!!open("/")
    }
    Element.prototype.matches=()=>false
    HTMLInputElement.prototype.setRangeText=()=>{throw Error()}
    HTMLElement.prototype.click=()=>{throw Error()}
    window.getComputedStyle=()=>({display:"none"})
    true
  `);
  const page = await outline();
  assert.equal(page.items.filter((item) => item.role === "textbox").length, 2);
  assert(!JSON.stringify(page).includes("private"));
  assert.deepEqual(
    page.items.map(({ role, name }) => [role, name]),
    [
      ["heading", "Title"],
      ["textbox", "Entry"],
      ["button", "Go"],
      ["combobox", ""],
      ["checkbox", ""],
      ["textbox", ""],
      ["button", "Off"],
    ],
  );
  assert.equal(page.items[0]!.level, 2);
  assert(page.items.at(-1)!.disabled);
  for (const { ref } of page.items) assert.match(ref, /^[a-f0-9]{32}$/);
  const [, field, go, select, checkbox] = page.items;
  const click = (ref: string) => perform(wc, { action: "click", document, ref });
  const press = (key: Extract<BrowserActInput, { action: "press" }>["key"]) =>
    perform(wc, { action: "press", document, key });
  const choose = (text: string) =>
    perform(wc, { action: "select", document, ref: select!.ref, text });
  await assert.rejects(click(page.items.at(-1)!.ref), { code: "not_allowed" });
  await perform(wc, {
    action: "type",
    document,
    ref: field!.ref,
    text: '");window.injected=true;//',
  });
  assert(
    await wc.executeJavaScript(
      `!window.injected && !pasted && document.activeElement.id==="t" && document.activeElement.value.endsWith("//")`,
    ),
  );
  await press("Backspace");
  assert(await wc.executeJavaScript(`document.activeElement.value.endsWith(";/")`));
  await press("Tab");
  assert.equal(await wc.executeJavaScript("document.activeElement.id"), "go");
  await press("Enter");
  await click(go!.ref);
  assert(await wc.executeJavaScript("clicked===2 && !picker && !popup && !gesture"));
  await assert.rejects(choose("Same"), { code: "not_allowed" });
  await assert.rejects(choose("Disabled"), { code: "not_allowed" });
  await choose("Next");
  assert(await wc.executeJavaScript('chosen && document.getElementById("s").selectedIndex===1'));
  await click(checkbox!.ref);
  assert((await outline()).items.find((item) => item.role === "checkbox")!.checked);
  await perform(wc, { action: "scroll", document, direction: "up" });
  await perform(wc, { action: "scroll", document, direction: "down" });
  assert(await wc.executeJavaScript("scrollY>0"));
  for (const id of ["file", "pass"]) {
    await wc.executeJavaScript(`document.getElementById("${id}").focus()`);
    await assert.rejects(press("Enter"), { code: "not_allowed" });
  }
  await wc.executeJavaScript(`
    const cover=document.createElement("div")
    cover.style.cssText="position:fixed;inset:0;background:blue;z-index:99"
    document.body.append(cover)
    true
  `);
  await assert.rejects(click(go!.ref), { code: "not_allowed" });
  await wc.executeJavaScript(
    'cover.remove();document.getElementById("go").textContent="Changed";true',
  );
  await assert.rejects(click(go!.ref), { code: "not_found" });
  const changed = (await outline()).items.find((item) => item.name === "Changed")!;
  await wc.executeJavaScript(
    'const original=document.getElementById("go"); original.replaceWith(original.cloneNode(true));true',
  );
  await assert.rejects(click(changed.ref), { code: "not_found" });
  await wc.executeJavaScript('document.getElementById("go").replaceWith(original);true');
  await assert.rejects(click(changed.ref), { code: "not_found" });
  assert.equal(await wc.executeJavaScript("clicked"), 2);
  await wc.executeJavaScript(`document.body.innerHTML="<button>B</button>".repeat(65);true`);
  const first = await outline();
  assert.equal(first.items.length, 64);
  assert.equal(first.next, 64);
  assert(first.truncated);
  const last = await outline(64);
  assert.equal(last.items.length, 1);
  assert.equal(last.next, null);
  await wc.executeJavaScript(
    `document.body.innerHTML=("<button>"+"🦈".repeat(101)+"</button>").repeat(65);true`,
  );
  const large = await outline();
  assert(large.next && large.next < 64 && large.next === large.items.length);
  assert(large.items.every((item) => item.name === "🦈".repeat(100)));
  await wc.executeJavaScript(
    `document.body.innerHTML="<span></span>".repeat(5000)+"<button>late</button>";true`,
  );
  const limited = await outline();
  assert(limited.truncated && limited.next === null && !limited.items.length);
  await wc.executeJavaScript(`document.body.textContent="a".repeat(1048577);true`);
  const huge = await outline();
  assert(huge.truncated && huge.next === null);
  await wc.executeJavaScript('document.body.innerHTML="<button>Again</button>";true');
  const expired = (await outline()).items[0]!;
  await readPage(wc, 0, undefined, "text", randomBytes(16).toString("hex"));
  await assert.rejects(click(expired.ref), { code: "not_found" });
  assert(await settled(wc));
  async function check(name: string, run: () => Promise<void>) {
    try {
      await run();
    } catch (error) {
      throw new Error(name, { cause: error });
    }
  }
  for (const kind of ["checkbox", "radio", "text", "textarea"]) {
    await check("changed " + kind, async () => {
      const text = kind === "text" || kind === "textarea";
      await wc.executeJavaScript(
        `document.body.innerHTML='${kind === "textarea" ? "<textarea></textarea>" : "<input type=" + kind + ">"}';true`,
      );
      const ref = (await outline()).items[0]!.ref;
      await wc.executeJavaScript(
        `document.body.firstElementChild.${text ? 'value="page"' : "checked=true"};true`,
      );
      await assert.rejects(
        text ? perform(wc, { action: "type", document, ref, text: "new" }) : click(ref),
        { code: "not_found" },
      );
      assert(
        await wc.executeJavaScript(
          `document.body.firstElementChild.${text ? 'value==="page"' : "checked===true"}`,
        ),
      );
      assert.notEqual((await outline()).items[0]!.ref, ref);
    });
  }
  await check("bounded field state stays in the guest", async () => {
    await wc.executeJavaScript(
      'document.body.innerHTML="<input>";document.body.firstElementChild.value="😀".repeat(2000);document.body.firstElementChild.focus();true',
    );
    const field = await outline();
    assert.equal(field.items.length, 1);
    assert(!JSON.stringify(field).includes("😀"));
    await press("Backspace");
    assert.equal(await wc.executeJavaScript("document.activeElement.value.length"), 3998);
    await wc.executeJavaScript('document.activeElement.value="x".repeat(4001);true');
    const oversized = await outline();
    assert(!oversized.items.length && oversized.truncated && oversized.next === null);
    await assert.rejects(press("Backspace"), { code: "not_allowed" });
    assert.equal(await wc.executeJavaScript("document.activeElement.value.length"), 4001);
  });
  await check("a field changed by focus cannot receive text", async () => {
    wc.debugger.attach();
    try {
      await wc.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true });
      await wc.executeJavaScript(
        'document.body.innerHTML="<input>";document.body.firstElementChild.onfocus=event=>event.target.value="page";true',
      );
      const ref = (await outline()).items[0]!.ref;
      await assert.rejects(perform(wc, { document, action: "type", ref, text: "new" }), {
        code: "not_allowed",
      });
      assert(await wc.executeJavaScript('document.activeElement.value==="page"'));
    } finally {
      wc.debugger.detach();
    }
  });
  for (const key of ["Backspace", "Delete"] as const) {
    await check(key + " preserves Unicode", async () => {
      await wc.executeJavaScript(
        `document.body.innerHTML="<input>";document.body.firstElementChild.focus();document.activeElement.value="A😀";document.activeElement.setSelectionRange(${key === "Backspace" ? "3,3" : "1,1"});true`,
      );
      await press(key);
      assert(
        await wc.executeJavaScript(
          'document.activeElement.value==="A" && document.activeElement.selectionStart===1',
        ),
      );
    });
  }
  for (const [key, start, end] of [
    ["Home", 3, 0],
    ["End", 0, 3],
    ["ArrowLeft", 3, 1],
    ["ArrowRight", 1, 3],
  ] as const) {
    await check(key + " moves the caret", async () => {
      await wc.executeJavaScript(
        `document.body.innerHTML="<input>";document.body.firstElementChild.focus();document.activeElement.value="A😀";document.activeElement.setSelectionRange(${start},${start});true`,
      );
      await press(key);
      assert.equal(await wc.executeJavaScript("document.activeElement.selectionStart"), end);
    });
  }
  for (const [key, start, end] of [
    ["ArrowDown", 0, 2],
    ["ArrowUp", 2, 0],
    ["ArrowRight", 0, 2],
    ["ArrowLeft", 2, 0],
    ["Home", 2, 0],
    ["End", 0, 2],
  ] as const) {
    await check(key + " selects an enabled option", async () => {
      await wc.executeJavaScript(`
        document.body.innerHTML="<select><option>A</option><option disabled>B</option><option>C</option></select>"
        document.body.firstElementChild.focus()
        document.activeElement.selectedIndex=${start}
        window.events=[]
        document.activeElement.oninput=()=>events.push("input")
        document.activeElement.onchange=()=>events.push("change")
        true
      `);
      await press(key);
      assert.equal(await wc.executeJavaScript("document.activeElement.selectedIndex"), end);
      assert.deepEqual(await wc.executeJavaScript("events"), ["input", "change"]);
    });
  }
  await check("PageDown and PageUp scroll the page", async () => {
    await wc.executeJavaScript(
      'document.body.innerHTML="<div style=height:400vh></div>";scrollTo(0,0);true',
    );
    await press("PageDown");
    assert(await wc.executeJavaScript("scrollY===innerHeight"));
    await press("PageUp");
    assert.equal(await wc.executeJavaScript("scrollY"), 0);
  });
  await check("shadow controls are not advertised", async () => {
    await wc.executeJavaScript(
      'document.body.innerHTML="<div></div><button>Outside</button>";document.body.firstElementChild.attachShadow({mode:"open"}).innerHTML="<button>Inside</button>";true',
    );
    assert.deepEqual(
      (await outline()).items.map((item) => item.name),
      ["Outside"],
    );
    assert((await readPage(wc, 0)).text.includes("Inside"));
  });
  await check("a changed selection invalidates the old reference", async () => {
    await wc.executeJavaScript(
      'document.body.innerHTML="<select><option>First</option><option>Second</option></select>";true',
    );
    const ref = (await outline()).items[0]!.ref;
    await wc.executeJavaScript("document.body.firstElementChild.selectedIndex=1;true");
    await assert.rejects(perform(wc, { document, action: "select", ref, text: "First" }), {
      code: "not_found",
    });
    assert.equal(await wc.executeJavaScript("document.body.firstElementChild.selectedIndex"), 1);
  });
  await check("direct selection preserves multiple selections", async () => {
    await wc.executeJavaScript(
      'document.body.innerHTML="<select multiple><option selected>A</option><option selected>B</option><option>C</option></select>";true',
    );
    const ref = (await outline()).items[0]!.ref;
    await assert.rejects(perform(wc, { document, action: "select", ref, text: "C" }), {
      code: "not_allowed",
    });
    assert.deepEqual(
      await wc.executeJavaScript(
        "Array.from(document.body.firstElementChild.selectedOptions, option => option.text)",
      ),
      ["A", "B"],
    );
  });
  await check("nested interactive target", async () => {
    await wc.executeJavaScript(
      `document.body.innerHTML='<button><span role="button">Child</span></button>';window.activated=false;document.body.firstElementChild.onclick=()=>window.activated=true;true`,
    );
    const parent = (await outline()).items[0]!;
    await assert.rejects(click(parent.ref), { code: "not_allowed" });
    assert.equal(await wc.executeJavaScript("activated"), false);
  });
  await check("bounded handle table across reads", async () => {
    await wc.executeJavaScript("document.body.replaceChildren();true");
    const refs = new Set<string>();
    for (let i = 0; i < 79; i++) {
      await wc.executeJavaScript(
        `document.body.insertAdjacentHTML("afterbegin","<button>B</button>".repeat(64));true`,
      );
      const batch = await outline();
      assert.equal(
        batch.items.length,
        i === 78 ? 8 : 64,
        "batch " + i + " count " + batch.items.length,
      );
      for (const item of batch.items) refs.add(item.ref);
      if (i === 78) assert(batch.truncated && batch.next === null);
    }
    assert.equal(refs.size, 5000);
  });
  await check("only the click's synchronous navigation is attributed to it", async () => {
    await wc.executeJavaScript(`
      document.body.innerHTML="<button>Route</button>"
      document.body.firstElementChild.onclick=()=>history.pushState({}, "", "/clicked")
      true
    `);
    const ref = (await outline()).items[0]!.ref;
    assert.equal(await click(ref), new URL("/clicked", wc.getURL()).href);
  });
  await check("do not borrow real user activation", async () => {
    await wc.executeJavaScript(
      'document.body.innerHTML="<button>Go</button>";window.activated=false;document.body.firstElementChild.onclick=()=>window.activated=true;true',
    );
    const ref = (await outline()).items[0]!.ref;
    assert(await wc.executeJavaScript("navigator.userActivation.isActive", true));
    await assert.rejects(click(ref), { code: "not_allowed" });
    assert.equal(await wc.executeJavaScript("activated"), false);
  });
}
