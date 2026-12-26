/** Each frame on the pipes is its length in four bytes, a byte for what it holds, and that. */
const headBytes = 4;
const connectionBytes = 4;
const controlKind = 1;
const dataKind = 2;

/** What the program may send in one message, and in one piece of a connection's bytes. */
export const maxAnswerBytes = 32 * 1024;
export const maxPieceBytes = 32 * 1024;
/** What the server may send in one message. */
export const maxOrderBytes = 1024 * 1024;

/** Bytes of one connection that the program sent and the server did not report as sent yet. */
export const connectionWindow = 128 * 1024;
export const maxConnections = 256;
/** How many of them only the addresses that showed a right key can take. */
export const keptConnections = 96;
/** What one address may have open, and a /48 of IPv6 as a whole. */
export const connectionsOfOne = 32;
export const connectionsOfWide = 96;
/** How many connections with a right key one link may have open. */
export const connectionsOfLink = 8;

export const maxStreams = 3;
export const maxSuggestionLength = 4000;
export const maxSuggestionsAnHour = 20;
export const maxItemText = 64 * 1024;
export const maxCopyItems = 2000;
export const maxCopyBytes = 2 * 1024 * 1024;

/** One line of the copy that a guest may see. `n` places it, and `rev` grows with each change. */
export interface CopyItem {
  n: number;
  rev: number;
  kind: "person" | "answer" | "step" | "waiting";
  text: string;
  state: "live" | "done" | "failed";
  /** The text was longer than a guest is sent. */
  cut?: true;
}

export interface LinkOrder {
  id: string;
  /** SHA-256 of the secret and, once a browser opened the link, of its key, in base64. */
  secret: string;
  key: string | null;
  /** The one address of the page under which the link works. */
  origin: string;
  until: number;
  title: string;
  suggest: boolean;
  /** Names the numbering of the items. Another one makes a page start over. */
  copy: string;
  /** Whether the computer of the session is away, so that nothing new can come. */
  away: boolean;
}

export type SuggestionAnswer = "taken" | "waiting" | "limit";

export const maxHookUploadBytes = 25 * 1024 * 1024;
export const hookBodyTimeoutMs = 30_000;

export interface HookLimits {
  body: number;
  headers: number;
  timeout: number;
}

export type Order =
  | { kind: "prove"; home: string; port: number }
  | { kind: "begin"; origins: string[]; hooks?: HookLimits }
  /** The page is reached under these addresses from now on. */
  | { kind: "allow"; origins: string[] }
  /** Answers one request for the path `/here/<ask>` with `word`. */
  | { kind: "number"; ask: string; word: string }
  | { kind: "link"; link: LinkOrder }
  | { kind: "opened"; link: string; ok: boolean }
  | { kind: "title"; link: string; title: string }
  /** The items start over with another numbering. Those that follow are all there are. */
  | { kind: "copy"; link: string; copy: string }
  /** The pages of the link start again with the items that came since `copy`. */
  | { kind: "copied"; link: string }
  | { kind: "away"; link: string; away: boolean }
  /** Every item before `first` is gone from the copy. */
  | { kind: "items"; link: string; items: CopyItem[]; first: number }
  | { kind: "stop"; link: string }
  | { kind: "suggested"; link: string; answer: SuggestionAnswer }
  /**
   * `address` is the same word for the same address until the server restarts, and tells nothing.
   * So is `wide` for a /48 of IPv6. `guest` says that a right key came from the address before.
   * `own` is a visit of the server itself, which has a place beside those of all others.
   */
  | {
      kind: "open";
      connection: number;
      address: string;
      wide?: string;
      guest: boolean;
      own?: true;
    }
  | { kind: "close"; connection: number }
  | { kind: "sent"; connection: number; bytes: number }
  | { kind: "result"; connection: number; status: number }
  | { kind: "ping"; n: number };

export const tries = ["read", "list", "write", "run", "connect", "own"] as const;
export type Try = (typeof tries)[number];
/** What became of a try: `worked`, or the code of the error that refused it. */
export type Proof = Record<Try, string>;

export type Answer =
  | { kind: "ready"; pid: number }
  | { kind: "proof"; proof: Proof }
  | { kind: "up" }
  | { kind: "opened"; link: string; key: string }
  | { kind: "watching"; link: string; count: number }
  | { kind: "suggestion"; link: string; text: string }
  | { kind: "stopped"; link: string }
  | { kind: "refused"; count: number }
  | { kind: "close"; connection: number }
  /** The right key of a link came on the connection. Said once for each connection. */
  | { kind: "guest"; connection: number; link: string }
  | {
      kind: "delivery";
      connection: number;
      hook: string;
      /** Only for an oversized body. All but the last piece fill the body limit. */
      more?: boolean | undefined;
      headers: Record<string, string>;
      body: string;
    }
  | { kind: "pong"; n: number };

function frame(kind: number, length: number): Buffer {
  const bytes = Buffer.allocUnsafe(headBytes + 1 + length);
  bytes.writeUInt32BE(1 + length, 0);
  bytes[headBytes] = kind;
  return bytes;
}

export const controlFrame = (message: Order | Answer): Buffer => messageFrame(message);

export function messageFrame(message: object): Buffer {
  const text = JSON.stringify(message);
  const bytes = frame(controlKind, Buffer.byteLength(text));
  bytes.write(text, headBytes + 1);
  return bytes;
}

export function dataFrame(connection: number, data: Uint8Array): Buffer {
  const bytes = frame(dataKind, connectionBytes + data.length);
  bytes.writeUInt32BE(connection, headBytes + 1);
  bytes.set(data, headBytes + 1 + connectionBytes);
  return bytes;
}

export interface FrameReader {
  control(message: unknown): void;
  data(connection: number, bytes: Buffer): void;
}

export class BadFrame extends Error {}

/** Reads frames from pieces of any length. It throws `BadFrame` and must not be fed again then. */
export class Frames {
  readonly #reader: FrameReader;
  readonly #maxControl: number;
  #chunks: Buffer[] = [];
  #held = 0;
  #wanted = headBytes;
  #inBody = false;

  constructor(reader: FrameReader, maxControl: number) {
    this.#reader = reader;
    this.#maxControl = maxControl;
  }

  feed(chunk: Buffer): void {
    this.#chunks.push(chunk);
    this.#held += chunk.length;
    while (this.#held >= this.#wanted) {
      const bytes = this.#take(this.#wanted);
      if (this.#inBody) {
        this.#wanted = headBytes;
        this.#inBody = false;
        this.#read(bytes);
        continue;
      }
      const length = bytes.readUInt32BE(0);
      if (length < 1 || length > 1 + Math.max(this.#maxControl, connectionBytes + maxPieceBytes))
        throw new BadFrame("The length of a frame is out of bounds");
      this.#wanted = length;
      this.#inBody = true;
    }
  }

  #take(length: number): Buffer {
    const all =
      this.#chunks.length === 1 ? (this.#chunks[0] as Buffer) : Buffer.concat(this.#chunks);
    const rest = all.subarray(length);
    this.#chunks = rest.length ? [rest] : [];
    this.#held = rest.length;
    return all.subarray(0, length);
  }

  #read(bytes: Buffer): void {
    const body = bytes.subarray(1);
    if (bytes[0] === controlKind) {
      if (body.length > this.#maxControl) throw new BadFrame("A message is too large");
      let message: unknown;
      try {
        message = JSON.parse(body.toString("utf8"));
      } catch {
        throw new BadFrame("A message is not JSON");
      }
      this.#reader.control(message);
    } else if (bytes[0] === dataKind) {
      if (body.length <= connectionBytes || body.length > connectionBytes + maxPieceBytes)
        throw new BadFrame("A piece of a connection is out of bounds");
      this.#reader.data(body.readUInt32BE(0), body.subarray(connectionBytes));
    } else throw new BadFrame("A frame holds something unknown");
  }
}
