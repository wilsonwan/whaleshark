import { rememberShow } from "../forge/show";

export function showEverythingInForge() {
  rememberShow("pullRequests", "everything");
  rememberShow("issues", "everything");
}
