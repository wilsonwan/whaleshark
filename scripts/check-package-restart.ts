import { checkRestart } from "./package-restart-check.ts";

const [image, root] = process.argv.slice(2);
if (!image || !root) throw new Error("Expected an AppImage and a folder");
const started = Date.now();
await checkRestart(image, root);
console.log(`The AppImage was replaced and runs again (${Date.now() - started} ms)`);
