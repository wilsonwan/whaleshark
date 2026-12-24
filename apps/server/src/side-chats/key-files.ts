import { basename } from "node:path/posix";
import { hasSecretName } from "../secret-files.ts";

const samples = /\.(?:example|sample|template|dist|defaults?)$/;

const moreNames = [
  /^\.envrc$/,
  /\.env$/,
  /\.(?:p8|ppk|kdbx?|tfvars|tfstate|gpg)$/,
  /\.tfvars\.json$/,
  /\.tfstate\.backup$/,
  /^_netrc$/,
  /^\.(?:yarnrc\.yml|pypirc|git-credentials|htpasswd|pgpass|my\.cnf|vault-token|dockercfg)$/,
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
  return hasSecretName(name) || moreNames.some((pattern) => pattern.test(name));
}
