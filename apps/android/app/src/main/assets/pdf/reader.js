window.addEventListener("message", ({ ports: [port] }) => {
  const send = (message) => port.postMessage(message);
  const broken = () => send("broken");
  const bytes = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
  const pending = new Map();
  const drawn = new Map();
  const slots = [];
  let unlock;
  let book;
  let first = 1;
  let destination;
  let previous;
  let scheduled = false;
  let ready = false;

  async function range(start, end) {
    const result = new Uint8Array(end - start);
    for (let offset = start; offset < end; offset += 262144) {
      const part = await new Promise((resolve) => {
        pending.set(offset, resolve);
        send("range:" + offset + ":" + Math.min(end - offset, 262144));
      });
      result.set(part, offset - start);
    }
    return result;
  }

  async function open(size, data) {
    const pdf = await import("./pdf.min.mjs");
    pdf.GlobalWorkerOptions.workerSrc = "./pdf.worker.min.mjs";
    class Source extends pdf.PDFDataRangeTransport {
      requestDataRange(start, end) {
        range(start, end).then((part) => this.onDataRange(start, part)).catch(broken);
      }
    }
    const assets = new URL("./", location.href).href;
    const task = pdf.getDocument({
      range: new Source(size, data, true),
      rangeChunkSize: 65536,
      disableStream: true,
      disableAutoFetch: true,
      useWasm: false,
      wasmUrl: assets,
      cMapUrl: assets,
      useWorkerFetch: false,
      verbosity: 0,
    });
    task.onPassword = (submit, reason) => {
      unlock = submit;
      send(reason === pdf.PasswordResponses.INCORRECT_PASSWORD ? "wrong" : "password");
    };
    book = await task.promise;
    send("pages:" + book.numPages);
    const page = await book.getPage(1);
    const sizeOne = page.getViewport({ scale: 1 });
    const fragment = document.createDocumentFragment();
    for (let n = 1; n <= book.numPages; n++) {
      const slot = document.createElement("section");
      slot.style.aspectRatio = sizeOne.width + "/" + sizeOne.height;
      slots[n] = slot;
      fragment.append(slot);
    }
    document.body.append(fragment);
    schedule();
  }

  function pageAt(y) {
    let low = 1;
    let high = book.numPages;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (slots[mid].offsetTop <= y) low = mid;
      else high = mid - 1;
    }
    return low;
  }

  function schedule() {
    if (scheduled || !slots.length) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      const top = visualViewport.pageTop;
      const bottom = top + visualViewport.height;
      first = pageAt(top + 1);
      const last = pageAt(bottom);
      const bottomReached = top > 0 && bottom >= document.documentElement.scrollHeight - 1;
      const current = destination >= first && destination <= last
        ? destination
        : bottomReached ? last : first;
      destination = undefined;
      const message = "visible:" + first + ":" + last + ":" + current;
      if (previous !== message) send(message);
      previous = message;
    });
  }

  async function paint(n, entry) {
    const page = await book.getPage(n);
    if (entry !== drawn.get(n)) return;
    entry.page = page;
    const slot = slots[n];
    const size = page.getViewport({ scale: 1 });
    slot.style.aspectRatio = size.width + "/" + size.height;
    const scale = Math.min(
      slot.clientWidth * devicePixelRatio * visualViewport.scale / size.width,
      Math.sqrt(4000000 / (size.width * size.height)),
    );
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    entry.canvas = canvas;
    entry.task = page.render({ canvas, viewport, annotationMode: 0 });
    await entry.task.promise;
    if (entry !== drawn.get(n)) return;
    slot.replaceChildren(canvas);
    if (!ready && n === first) {
      ready = true;
      send("ready");
    }
    schedule();
  }

  function release(n, entry) {
    drawn.delete(n);
    entry.task?.cancel();
    if (entry.canvas) {
      entry.canvas.remove();
      entry.canvas.width = entry.canvas.height = 0;
    }
    entry.page?.cleanup();
  }

  function draw(from, to, current) {
    for (const [n, entry] of drawn)
      if (n < from || n > to) release(n, entry);
    for (const n of [current, ...Array.from({ length: to - from + 1 }, (_, i) => i + from)]) {
      if (drawn.has(n)) continue;
      const entry = {};
      drawn.set(n, entry);
      paint(n, entry).catch(() => {
        if (entry === drawn.get(n)) broken();
      });
    }
  }

  port.onmessage = ({ data }) => {
    if (data.startsWith("unlock:")) {
      const submit = unlock;
      unlock = undefined;
      submit?.(data.slice(7));
      return;
    }
    const [action, a, b, c] = data.split(":");
    if (action === "start") open(Number(a), bytes(b)).catch(broken);
    if (action === "range") {
      const offset = Number(a);
      pending.get(offset)?.(bytes(b));
      pending.delete(offset);
    }
    if (action === "draw") draw(Number(a), Number(b), Number(c));
    if (action === "go") {
      destination = Number(a);
      slots[destination]?.scrollIntoView();
      schedule();
    }
  };
  window.addEventListener("scroll", schedule);
  visualViewport.addEventListener("scroll", schedule);
  let refresh;
  visualViewport.addEventListener("resize", () => {
    schedule();
    clearTimeout(refresh);
    refresh = setTimeout(() => {
      for (const [n, entry] of drawn) release(n, entry);
      previous = undefined;
      schedule();
    }, 200);
  });
  window.addEventListener("resize", () => slots[first]?.scrollIntoView());
  send("start");
}, { once: true });
