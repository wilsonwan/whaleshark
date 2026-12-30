type Reviver = (
  this: unknown,
  key: string,
  value: unknown,
  context?: { source?: string },
) => unknown;
const { rawJSON, isRawJSON } = JSON as unknown as {
  rawJSON: (text: string) => unknown;
  isRawJSON: (value: unknown) => boolean;
};

export { isRawJSON };

const keepNumber: Reviver = (_key, value, context) =>
  typeof value === "number" && context?.source !== undefined && String(value) !== context.source
    ? rawJSON(context.source)
    : value;

/**
 * Parses JSON so that `JSON.stringify` gives every number back as it was written. One that would
 * change, such as an id of 20 digits, becomes an object that only `JSON.stringify` can read.
 */
export function parseExactly(text: string): unknown {
  return JSON.parse(text, keepNumber);
}
