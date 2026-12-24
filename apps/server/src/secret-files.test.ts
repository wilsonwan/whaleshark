import { expect, test } from "vite-plus/test";
import { hasSecretName, patchHoldsKey } from "./secret-files.ts";

test.each([
  ".env",
  "app/.env",
  ".ENV",
  ".env.local",
  ".env.production",
  ".env.example.local",
  "server.pem",
  "tls/server.KEY",
  "id_rsa",
  "id_ed25519",
  "id_ecdsa_sk",
  "id_rsa_work",
  "id_rsa.bak",
  "store.p12",
  "store.pfx",
  "release.jks",
  "debug.keystore",
  ".npmrc",
  ".netrc",
  "config/credentials.json",
])("%s has the name of a secret", (path) => expect(hasSecretName(path)).toBe(true));

test.each([
  ".env.example",
  ".env.sample",
  ".env.template",
  ".env.production.example",
  ".environment",
  "env",
  ".env/bin/python",
  "id_rsa.pub",
  "id_rsa_work.pub",
  "id_rsaline.ts",
  "monkey",
  "keys.ts",
  "my-credentials.json.ts",
  "npmrc",
])("%s has not", (path) => expect(hasSecretName(path)).toBe(false));

test("a patch with a line that begins a private key is noticed", () => {
  expect(patchHoldsKey("@@ -0,0 +1 @@\n+-----BEGIN RSA PRIVATE KEY-----\n+x")).toBe(true);
  expect(patchHoldsKey('+const start = "-----BEGIN RSA PRIVATE KEY-----";')).toBe(false);
});
