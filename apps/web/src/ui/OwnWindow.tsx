import { useEffect, useEffectEvent, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { getAppearance, subscribeAppearance } from "../theme";
import { OwnWindowBody } from "./own-window-body";

const styles = 'link[rel="stylesheet"], style';

/** Gives the page the look of the app, and settles when its style sheets are there. */
async function dress(page: Document): Promise<void> {
  const copies = [...document.querySelectorAll<HTMLElement>(styles)].map((source) => {
    const copy = page.importNode(source, true);
    if (source instanceof HTMLLinkElement) copy.setAttribute("href", source.href);
    return copy;
  });
  const loading = copies
    .filter((copy) => copy.localName === "link")
    .map(
      (link) =>
        new Promise<void>((settle) => {
          link.addEventListener("load", () => settle());
          link.addEventListener("error", () => settle());
        }),
    );
  page.head.append(...copies);
  await Promise.all(loading);
}

/**
 * Keeps theme, fonts and size of the page the same as in the app. Returns a stop. The page scales
 * itself, as the zoom of the app's window is not its own.
 */
function followLook(page: Document): () => void {
  const root = page.documentElement;
  const copy = () => {
    for (const { name, value } of document.documentElement.attributes)
      root.setAttribute(name, value);
    root.style.setProperty("--ui-scale", String(getAppearance().zoom / 100));
  };
  copy();
  return subscribeAppearance(copy);
}

/** Shows its children in a second window. Only one with the same `name` is open at a time. */
export function OwnWindow({
  name,
  title,
  width,
  height,
  onClose,
  children,
}: {
  name: string;
  title: string;
  width: number;
  height: number;
  /** The person closed the window, or it could not be opened. */
  onClose: () => void;
  children: ReactNode;
}) {
  const [body, setBody] = useState<HTMLElement>();
  const closed = useEffectEvent(onClose);
  useEffect(() => {
    const own = window.open("about:blank", name, `popup,width=${width},height=${height}`);
    if (!own) return closed();
    let isOpen = true;
    const stopLook = followLook(own.document);
    const close = () => own.close();
    const gone = () => {
      if (isOpen) closed();
    };
    own.addEventListener("pagehide", gone);
    window.addEventListener("pagehide", close);
    void dress(own.document).then(() => {
      if (isOpen) setBody(own.document.body);
    });
    return () => {
      isOpen = false;
      stopLook();
      window.removeEventListener("pagehide", close);
      setBody(undefined);
      close();
    };
  }, [name, width, height]);
  useEffect(() => {
    if (body) body.ownerDocument.title = title;
  }, [body, title]);
  return body && createPortal(<OwnWindowBody value={body}>{children}</OwnWindowBody>, body);
}
