export const questionTimeoutMs = 600_000;
/** After the request line the helper sends only this byte, and only if its own deadline expires. */
export const questionExpired = Buffer.from([0x04]);
