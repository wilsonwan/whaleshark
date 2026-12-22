import type { BrowserWindow, Session, WebContents } from "electron";
import { hostPages, pagePartition } from "./page-view";

export interface Profile {
  partition: Session;
  serve: (html: string) => { url: string };
}

/** Shows pages inside a check's own window, in the way the app shows them inside its shell. */
export function pageShell(win: BrowserWindow) {
  const shell = win.webContents;
  let next: { url: string; partition: Session; bind: (contents: WebContents) => void } | undefined;
  hostPages(
    shell,
    () => next?.partition,
    (url) => (next?.url === url ? next.bind : undefined),
  );
  let popups = false;
  shell.on("will-attach-webview", (_event, preferences) => {
    if (popups) Object.assign(preferences, { disablePopups: false });
  });
  let shown = 0;
  return async (
    { partition, serve }: Profile,
    html: string,
    before?: (contents: WebContents) => void,
    allowPopups = false,
  ) => {
    popups = allowPopups;
    const { url } = serve(html);
    let loaded!: Promise<void>;
    const attached = new Promise<WebContents>((resolve) => {
      next = {
        url,
        partition,
        bind(contents) {
          loaded = new Promise((done) => {
            contents.once("did-finish-load", () => done());
          });
          before?.(contents);
          resolve(contents);
        },
      };
    });
    const name = "page" + ++shown;
    await shell.executeJavaScript(`{
      const view = document.createElement("webview");
      Object.assign(view, { id: ${JSON.stringify(name)}, src: ${JSON.stringify(url)}, partition: ${JSON.stringify(pagePartition)} });
      document.body.append(view);
    }`);
    return {
      wc: await attached,
      url,
      loaded,
      close: () =>
        shell.executeJavaScript(`document.getElementById(${JSON.stringify(name)}).remove()`),
    };
  };
}
