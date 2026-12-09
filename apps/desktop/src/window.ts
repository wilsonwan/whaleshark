import type { BrowserWindowConstructorOptions } from "electron";
export function windowOptions(preload: string, smoke: boolean): BrowserWindowConstructorOptions {
  return {
    width: 900,
    height: 640,
    webPreferences: {
      preload,
      additionalArguments: smoke ? ["--smoke"] : [],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  };
}
