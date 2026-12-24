const names: readonly RegExp[] = [
  /^\.env$/,
  /^\.env\.(?!(?:.*\.)?(?:example|sample|template)$)/,
  /\.(?:pem|key|p12|pfx|jks|keystore)$/,
  /^id_(?:rsa|dsa|ecdsa|ed25519)(?!.*\.pub$)(?:_sk)?(?:$|[._-])/,
  /^\.npmrc$/,
  /^\.netrc$/,
  /^credentials\.json$/,
];

const keyStart = "-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----|PuTTY-User-Key-File-";
const startsWithKey = new RegExp(`^\\s*(?:${keyStart})`);
const lineWithKey = new RegExp(`^[-+ ]?\\s*(?:${keyStart})`, "m");

/** Whether a file of this name most likely holds a secret. Only the last part of the path counts. */
export function hasSecretName(path: string) {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  return names.some((pattern) => pattern.test(name));
}

/** Whether a text begins as a private key. A byte order mark and blank space before it are passed over. */
export const isPrivateKey = (text: string) => startsWithKey.test(text);

/** Whether a line of a patch begins a private key. */
export const patchHoldsKey = (patch: string) => lineWithKey.test(patch);
