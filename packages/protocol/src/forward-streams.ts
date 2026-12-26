import {
  computerStreamWindow,
  encodeStreamControl,
  encodeStreamData,
  isOpen,
  maxStream,
  maxStreamData,
  streamWindow,
  type StreamControl,
  type StreamFrame,
  type StreamOpen,
  type StreamResult,
} from "./forward-frames.ts";

export const maxForwardStreams = 64;
export const reservedStreamBytes = 2048;
export const maxStreamOutput = 256 * 1024;
export const maxStreamControls = 128 * 1024;
const sharedBytes = maxStreamOutput - maxForwardStreams * reservedStreamBytes;
const dataOverhead = 9;

/** A half-open byte source and destination. One read and one write at a time.
 * Complete a read with null for EOF. Complete writes only after back-pressure clears.
 * The owner calls reset on errors. Destroy cancels pending operations. */
export interface ForwardEndpoint {
  readSize: number;
  read(limit: number, done: (data: Uint8Array | null) => void): void;
  write(data: Uint8Array, done: () => void): void;
  end(done: () => void): void;
  destroy(): void;
}

export interface ForwardRequest {
  accept(endpoint: ForwardEndpoint): void;
  refuse(code: Exclude<StreamResult, "ok">): void;
  reset(): void;
  signal: AbortSignal;
}

export interface ForwardCarrier {
  write(bytes: Uint8Array, stream?: number): void;
  /** Drop queued frames in order, reporting their size and the bytes queued behind each. */
  discardStream?(stream: number, removed: (size: number, behind: number) => void): void;
  blocked?(): boolean;
  unsentBytes(): number;
  /** Runs work on a later event-loop turn. */
  schedule(work: () => void): void;
  cut(cause?: unknown): void;
  onOpen?(open: StreamOpen, request: ForwardRequest): void;
}

export type StreamTarget =
  | { type: "open"; session: string; port: number; family?: 4 | 6 }
  | { type: "open-phones" }
  | { type: "open-computer"; computer: string }
  | { type: "open-ssh" };

export interface ForwardHandle {
  result: Promise<StreamResult | "reset">;
  reset(): void;
}

interface Pending {
  state: "pending";
  result?: (code: StreamResult | "reset") => void;
  endpoint?: ForwardEndpoint;
}

interface Live {
  state: "live";
  endpoint: ForwardEndpoint;
  sent: number;
  reading: number;
  ready?: Uint8Array;
  sentEnd: boolean;
  received: number;
  writing: boolean;
  waiting?: Uint8Array;
  waitingBytes: number;
  credit: number;
  returning: boolean;
  destination: "open" | "ending" | "finished";
}

interface Entry {
  id: number;
  /** Its window is its own, and it takes nothing from what the other streams share. */
  isWide: boolean;
  abort: AbortController;
  io: Pending | Live;
}

interface ControlWrite {
  end: number;
  size: number;
  credit?: number;
}

export function nextStreamNumber(previous: number): number {
  if (previous >= maxStream) throw new RangeError("Stream numbers exhausted");
  return previous + 1;
}

const isWide = ({ type }: Pick<StreamOpen, "type">) =>
  type === "open-computer" || type === "open-ssh";

const windowOf = ({ isWide }: Entry) => (isWide ? computerStreamWindow : streamWindow);

export class ForwardStreams {
  #carrier: ForwardCarrier;
  #entries = new Map<number, Entry>();
  #highest = 0;
  #closed = false;
  #scheduled = false;
  #written = 0;
  #controls = new Set<ControlWrite>();
  #controlBytes = 0;

  constructor(carrier: ForwardCarrier) {
    this.#carrier = carrier;
  }

  open(target: StreamTarget, endpoint: ForwardEndpoint): ForwardHandle {
    if (this.#closed || this.#carrier.onOpen) throw new Error("Cannot open a stream");
    if (this.#entries.size >= maxForwardStreams) throw new RangeError("Too many streams");
    const stream = nextStreamNumber(this.#highest);
    const bytes = encodeStreamControl({ ...target, stream });
    this.#highest = stream;
    let resolve!: (code: StreamResult | "reset") => void;
    const result = new Promise<StreamResult | "reset">((done) => {
      resolve = done;
    });
    this.#add(stream, isWide(target), { state: "pending", endpoint, result: resolve });
    this.#control(bytes);
    return {
      result,
      reset: () => {
        const entry = this.#entries.get(stream);
        if (entry) this.#reset(entry);
      },
    };
  }

  #add(id: number, isWide: boolean, io: Pending): Entry {
    const entry = { id, isWide, io, abort: new AbortController() };
    this.#entries.set(id, entry);
    return entry;
  }

  receive(frame: StreamFrame): boolean {
    if (this.#closed) return false;
    const { stream, type } = frame;
    const entry = this.#entries.get(stream);
    if (!entry) {
      if (
        this.#carrier.onOpen &&
        (isOpen(frame) || type === "invalid_open") &&
        stream > this.#highest
      ) {
        this.#highest = stream;
        if (isOpen(frame)) this.#request(frame);
        else this.#send({ type: "result", stream, code: "invalid_params" });
      }
      return true;
    }
    const { io } = entry;
    if (type === "reset") this.#remove(entry);
    else if (io.state === "pending" && type === "result" && io.endpoint) {
      io.result?.(frame.code);
      if (frame.code === "ok") this.#start(entry, io.endpoint);
      else this.#remove(entry);
    } else if (io.state !== "live") this.#reset(entry);
    else if (type === "credit" && frame.bytes <= io.sent) {
      io.sent -= frame.bytes;
      this.#finish(entry, io);
      this.#wake();
    } else if (type === "end" && io.destination === "open") {
      io.destination = "ending";
      if (!io.writing) this.#end(entry, io);
    } else if (
      type === "data" &&
      io.destination === "open" &&
      frame.data.length <= this.#available(entry, io, "received")
    ) {
      io.received += frame.data.length;
      if (io.writing) {
        const required = io.waitingBytes + frame.data.length;
        if (!io.waiting || io.waiting.length < required) {
          const buffer = new Uint8Array(
            Math.min(windowOf(entry), Math.max(required, io.waitingBytes * 2)),
          );
          if (io.waiting) buffer.set(io.waiting);
          io.waiting = buffer;
        }
        io.waiting.set(frame.data, io.waitingBytes);
        io.waitingBytes += frame.data.length;
      } else this.#write(entry, io, frame.data);
    } else this.#reset(entry);
    return true;
  }

  #request(open: StreamOpen): void {
    const { stream } = open;
    const entry = this.#add(stream, isWide(open), { state: "pending" });
    const { signal } = entry.abort;
    const refuse = (code: Exclude<StreamResult, "ok">) => {
      if (signal.aborted || entry.io.state !== "pending") return;
      this.#remove(entry);
      this.#send({ type: "result", stream, code });
    };
    this.#carrier.onOpen?.(open, {
      signal,
      refuse,
      reset: () => this.#reset(entry),
      accept: (endpoint) => {
        if (signal.aborted || entry.io.state !== "pending") return endpoint.destroy();
        this.#start(entry, endpoint);
        this.#send({ type: "result", stream, code: "ok" });
      },
    });
  }

  #start(entry: Entry, endpoint: ForwardEndpoint): void {
    entry.io = {
      state: "live",
      endpoint,
      sent: 0,
      reading: 0,
      sentEnd: false,
      received: 0,
      writing: false,
      waitingBytes: 0,
      credit: 0,
      returning: false,
      destination: "open",
    };
    this.#wake();
  }

  #write(entry: Entry, io: Live, data: Uint8Array): void {
    io.writing = true;
    const length = data.length;
    try {
      io.endpoint.write(data, () => {
        if (entry.abort.signal.aborted) return;
        io.writing = false;
        io.credit += length;
        this.#returnCredit(entry, io);
        if (entry.abort.signal.aborted) return;
        if (io.waiting) {
          const next = io.waiting.subarray(0, io.waitingBytes);
          io.waiting = undefined;
          io.waitingBytes = 0;
          this.#write(entry, io, next);
        } else if (io.destination === "ending") this.#end(entry, io);
      });
    } catch (error) {
      this.#reset(entry, error);
    }
  }

  #returnCredit(entry: Entry, io: Live): void {
    if (io.returning) this.#progress();
    if (io.returning || !io.credit) return;
    const bytes = io.credit;
    io.received -= bytes;
    io.credit = 0;
    io.returning = true;
    this.#send({ type: "credit", stream: entry.id, bytes });
    this.#finish(entry, io);
  }

  #finish(entry: Entry, io: Live): void {
    if (io.sentEnd && io.destination === "finished" && !io.sent && !io.received)
      this.#remove(entry, false);
  }

  #end(entry: Entry, io: Live): void {
    try {
      io.endpoint.end(() => {
        io.destination = "finished";
        this.#finish(entry, io);
      });
    } catch (error) {
      this.#reset(entry, error);
    }
  }

  #available({ isWide }: Entry, io: Live, direction: "sent" | "received"): number {
    const count = (stream: Live) =>
      direction === "received"
        ? stream.received
        : stream.sent + stream.reading + (stream.ready?.length ?? 0);
    if (isWide) return computerStreamWindow - count(io);
    let left = sharedBytes;
    for (const entry of this.#entries.values()) {
      if (entry.io.state === "live" && !entry.isWide)
        left -= Math.max(0, count(entry.io) - reservedStreamBytes);
    }
    const used = count(io);
    return Math.min(streamWindow - used, left + Math.max(0, reservedStreamBytes - used));
  }

  #wake(): void {
    if (this.#scheduled || this.#closed || !this.#entries.size) return;
    this.#scheduled = true;
    this.#carrier.schedule(() => {
      this.#scheduled = false;
      this.#pump();
    });
  }

  #pump(): void {
    if (
      this.#closed ||
      this.#carrier.blocked?.() ||
      this.#carrier.unsentBytes() + dataOverhead >= maxStreamOutput
    )
      return;
    for (const entry of this.#entries.values()) {
      const { io, id } = entry;
      if (io.state !== "live" || io.sentEnd || io.reading) continue;
      if (!io.ready) {
        const available = this.#available(entry, io, "sent");
        const size = Math.min(io.endpoint.readSize, Math.max(reservedStreamBytes, available));
        if (size < 1 || size > maxStreamData || !Number.isInteger(size)) {
          this.#reset(entry);
          continue;
        }
        if (available < size) continue;
        io.reading = size;
        try {
          io.endpoint.read(size, (data) => {
            if (entry.abort.signal.aborted) return;
            io.reading = 0;
            if (data === null) {
              io.sentEnd = true;
              this.#send({ type: "end", stream: id });
              this.#finish(entry, io);
            } else if (!data.length || data.length > size) this.#reset(entry);
            else io.ready = data;
            this.#wake();
          });
        } catch (error) {
          this.#reset(entry, error);
        }
      }
      if (
        !io.ready ||
        io.ready.length + dataOverhead + this.#carrier.unsentBytes() > maxStreamOutput
      )
        continue;
      const data = io.ready;
      io.ready = undefined;
      io.sent += data.length;
      this.#entries.delete(id);
      this.#entries.set(id, entry);
      this.#emit(encodeStreamData(id, data), id);
      this.#wake();
      return;
    }
  }

  #send(control: StreamControl): void {
    this.#control(
      encodeStreamControl(control),
      this.#entries.has(control.stream) ? control.stream : undefined,
      control.type === "credit" ? control.stream : undefined,
    );
  }

  #control(bytes: Uint8Array, stream?: number, credit?: number): void {
    if (this.#closed) return;
    this.#progress();
    if (this.#controlBytes + bytes.length > maxStreamControls) return this.#carrier.cut();
    this.#controlBytes += bytes.length;
    this.#controls.add({ end: this.#written + bytes.length, size: bytes.length, credit });
    this.#emit(bytes, stream);
  }

  #emit(bytes: Uint8Array, stream?: number): void {
    try {
      this.#carrier.write(bytes, stream);
    } catch (error) {
      this.#carrier.cut(error);
    }
  }

  /** Count every write on the ordered carrier, including ordinary messages. */
  written(bytes: number): void {
    this.#written += bytes;
  }

  #progress(): void {
    const sent = this.#written - this.#carrier.unsentBytes();
    for (const write of this.#controls) {
      if (write.end > sent) break;
      this.#controls.delete(write);
      this.#controlBytes -= write.size;
      if (write.credit !== undefined) {
        const entry = this.#entries.get(write.credit);
        if (entry?.io.state === "live") {
          entry.io.returning = false;
          this.#returnCredit(entry, entry.io);
        }
      }
    }
  }

  drained(): void {
    this.#progress();
    this.#wake();
  }

  #reset(entry: Entry, cause?: unknown): void {
    if (entry.abort.signal.aborted) return;
    this.#remove(entry, true, cause);
    this.#send({ type: "reset", stream: entry.id });
  }

  #remove(entry: Entry, discard = true, cause?: unknown): void {
    if (!this.#entries.delete(entry.id)) return;
    if (discard)
      this.#carrier.discardStream?.(entry.id, (size, behind) => {
        const end = this.#written - behind;
        this.#written -= size;
        for (const write of this.#controls) {
          if (write.end === end) {
            this.#controls.delete(write);
            this.#controlBytes -= write.size;
          } else if (write.end > end) write.end -= size;
        }
      });
    const { io } = entry;
    entry.abort.abort(cause);
    if (io.state === "pending") io.result?.("reset");
    else {
      io.waiting = undefined;
      io.ready = undefined;
    }
    io.endpoint?.destroy();
    this.#wake();
  }

  close(): void {
    this.#closed = true;
    this.#controls.clear();
    this.#controlBytes = 0;
    for (const entry of this.#entries.values()) this.#remove(entry);
  }
}
