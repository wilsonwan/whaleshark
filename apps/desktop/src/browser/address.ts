import { browserAddress as address, boundedBrowserAddress as bounded } from "@whaleshark/protocol";
export { validBrowserPort as validPort } from "@whaleshark/protocol";
export { address, bounded };

export function destination(text: string, origin: string, socket = false) {
  if (!bounded(text)) return false;
  if (socket) {
    if (!/^wss?:\/\//.test(text)) return false;
    text = text.replace(/^ws/, "http");
  }
  return address(text)?.origin === origin;
}
