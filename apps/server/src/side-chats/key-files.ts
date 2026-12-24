import { basename } from "node:path/posix";

const samples = /\.(?:example|sample|template|dist|defaults?)$/;

const names = [
  /^\.env(?:rc|\..+)?$/,
  /\.env$/,
  /\.(?:pem|key|p8|p12|pfx|jks|keystore|ppk|kdbx?|tfvars|tfstate|gpg)$/,
  /\.tfvars\.json$/,
  /\.tfstate\.backup$/,
  /^id_(?:rsa|dsa|ecdsa|ed25519)(?:_sk)?$/,
  /^[._]netrc$/,
  /^\.(?:npmrc|yarnrc\.yml|pypirc|git-credentials|htpasswd|pgpass|my\.cnf|vault-token|dockercfg)$/,
  /^(?:client[-_])?(?:credentials?|secrets?)(?:\.(?:json|ya?ml|toml|ini|txt|xml|properties))?$/,
  /^service[-_]?account.*\.json$/,
  /^kubeconfig$/,
];

const folders = new Set([".ssh", ".aws", ".gnupg", ".kube", ".azure", ".gcloud"]);

/** Whether a file is one that usually holds keys or passwords, by its name or its folder. */
export function isKeyFile(path: string): boolean {
  const folded = path.toLowerCase();
  const name = basename(folded);
  if (folded.split("/").some((part) => folders.has(part))) return true;
  if (folded === ".docker/config.json" || folded.endsWith("/.docker/config.json")) return true;
  if (samples.test(name)) return false;
  return names.some((pattern) => pattern.test(name));
}

/** Whether a text is a private key, which starts with its own header whatever its file's name is. */
export function isPrivateKey(text: string): boolean {
  return /^\s*(?:-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|PuTTY-User-Key-File-\d)/.test(
    text,
  );
}
