/** Names one piece of work: the trace is shared by everything that one act of a person led to. */
export interface Trace {
  /** 32 lowercase hexadecimal digits, not all zero. */
  trace: string;
  /** 16 lowercase hexadecimal digits, not all zero. */
  span: string;
}

const traceParent = /^00-(?!0{32})([0-9a-f]{32})-(?!0{16})([0-9a-f]{16})-[0-9a-f]{2}$/;

/** As a W3C `traceparent` of version 00. */
export const formatTrace = ({ trace, span }: Trace) => `00-${trace}-${span}-01`;

/** Reads what `formatTrace` writes. Undefined for anything else. */
export function readTrace(value: unknown): Trace | undefined {
  const match = typeof value === "string" ? traceParent.exec(value) : null;
  return match ? { trace: match[1]!, span: match[2]! } : undefined;
}

function randomHex(bytes: number): string {
  const values = crypto.getRandomValues(new Uint8Array(bytes));
  values[0]! |= 1;
  return Array.from(values, (value) => value.toString(16).padStart(2, "0")).join("");
}

/** A new piece of work, as a part of another when that is given. */
export const newTrace = (parent?: Trace): Trace => ({
  trace: parent?.trace ?? randomHex(16),
  span: randomHex(8),
});
