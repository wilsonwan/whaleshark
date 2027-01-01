import { useFullScreenDialog } from "../layout";
import { Dialog } from "@base-ui/react/dialog";
import { ChevronLeft, ChevronRight, LoaderCircle, X, ZoomIn, ZoomOut } from "lucide-react";
import { type KeyboardEvent, type MouseEvent, useLayoutEffect, useRef, useState } from "react";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { IconButton } from "../ui/IconButton";
import { Revealed } from "../ui/Revealed";
import { plainText } from "../git";
import { PictureActions, usePictureActions } from "./PictureActions";
import type { PictureRef } from "./store";
import { paperOf, usePicture } from "./use-picture";

export interface NamedPicture extends PictureRef {
  name: string;
}

export interface Zoom {
  /** The width the picture is drawn at. */
  width: number;
  /** The point of the picture that stays in the middle, from 0 to 1 along each side. */
  x: number;
  y: number;
}

/** As large as the file gives it, and at least twice as large as when it is seen whole. */
export function zoomedWidth(natural: number, whole: number) {
  return Math.max(natural, whole * 2);
}

/** A picture that is seen whole, and larger after a press. Its parent is its frame. */
export function Stage({
  url,
  name,
  zoom,
  setZoom,
}: {
  url: string;
  name: string;
  zoom: Zoom | null;
  setZoom: (zoom: Zoom | null) => void;
}) {
  const stage = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = stage.current;
    if (!element || !zoom) return;
    element.scrollLeft = element.scrollWidth * zoom.x - element.clientWidth / 2;
    element.scrollTop = element.scrollHeight * zoom.y - element.clientHeight / 2;
  }, [zoom]);
  function toggle(event: MouseEvent<HTMLImageElement>) {
    if (zoom) return setZoom(null);
    const image = event.currentTarget;
    const place = image.getBoundingClientRect();
    setZoom({
      width: zoomedWidth(image.naturalWidth, place.width),
      x: (event.clientX - place.left) / place.width,
      y: (event.clientY - place.top) / place.height,
    });
  }
  return (
    <div
      ref={stage}
      tabIndex={zoom ? 0 : undefined}
      role={zoom ? "group" : undefined}
      aria-label={zoom ? "Picture, zoomed in" : undefined}
      className={cx("absolute inset-0 flex", zoom ? "overflow-auto" : "p-4 pt-0")}
    >
      <img
        alt={name}
        draggable={false}
        src={url}
        onClick={toggle}
        style={{ ...paperOf(url), width: zoom?.width }}
        className={cx(
          "m-auto",
          zoom ? "max-w-none shrink-0 cursor-zoom-out" : "max-h-full max-w-full cursor-zoom-in",
        )}
      />
    </div>
  );
}

/** The pictures of one message, one at a time over the whole window. */
export function PictureViewer({
  pictures,
  start,
  close,
}: {
  pictures: readonly NamedPicture[];
  start: number;
  close: () => void;
}) {
  useFullScreenDialog();
  const [index, setIndex] = useState(start);
  const [zoom, setZoom] = useState<Zoom | null>(null);
  const area = useRef<HTMLDivElement>(null);
  const named = pictures[index]!;
  const actions = usePictureActions(named, named.name, close);
  const picture = usePicture(named);
  const several = pictures.length > 1;
  function go(step: number) {
    if (!pictures[index + step]) return;
    setIndex(index + step);
    setZoom(null);
  }
  function onKeyDown(event: KeyboardEvent) {
    if (zoom || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key === "ArrowLeft") go(-1);
    else if (event.key === "ArrowRight") go(1);
  }
  function toggleZoom() {
    const image = area.current?.querySelector("img");
    if (zoom || !image) return setZoom(null);
    const width = zoomedWidth(image.naturalWidth, image.getBoundingClientRect().width);
    setZoom({ width, x: 0.5, y: 0.5 });
  }
  return (
    <Dialog.Root open onOpenChange={(open) => !open && close()}>
      <Dialog.Portal>
        <Dialog.Popup
          onContextMenu={actions.events.onContextMenu}
          onKeyDown={(event) => {
            actions.events.onKeyDown?.(event);
            onKeyDown(event);
          }}
          className="no-drag fixed inset-0 z-50 flex scheme-dark flex-col bg-window text-primary"
        >
          <div className="flex items-center gap-1 px-3 py-2">
            <div className="flex min-w-0 flex-1 items-baseline gap-2 pl-1">
              <Dialog.Title className="min-w-0 truncate text-ui font-medium">
                <Revealed text={named.name} />
              </Dialog.Title>
              {several && (
                <span aria-live="polite" className="shrink-0 text-small text-muted tabular-nums">
                  {index + 1} of {pictures.length}
                </span>
              )}
            </div>
            {several && (
              <>
                <IconButton
                  label="Previous picture"
                  icon={<ChevronLeft />}
                  focusableWhenDisabled
                  disabled={index === 0}
                  onClick={() => go(-1)}
                />
                <IconButton
                  label="Next picture"
                  icon={<ChevronRight />}
                  focusableWhenDisabled
                  disabled={index === pictures.length - 1}
                  onClick={() => go(1)}
                />
              </>
            )}
            <IconButton
              label={zoom ? "Show the whole picture" : "Zoom in"}
              icon={zoom ? <ZoomOut /> : <ZoomIn />}
              focusableWhenDisabled
              disabled={picture.state !== "shown"}
              onClick={toggleZoom}
            />
            <PictureActions
              actions={actions}
              key={named.id}
              name={named.name}
              url={picture.state === "shown" ? picture.url : undefined}
            />
            <Dialog.Close render={<IconButton label="Close" icon={<X />} />} />
          </div>
          <div ref={area} className="relative min-h-0 flex-1">
            {picture.state === "shown" ? (
              <Stage
                key={named.id}
                url={picture.url}
                name={`Picture, ${plainText(named.name)}`}
                zoom={zoom}
                setZoom={setZoom}
              />
            ) : (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-ui">
                {picture.state === "waiting" ? (
                  <LoaderCircle
                    role="img"
                    aria-label="Loading picture"
                    className="size-6 animate-spin text-muted"
                  />
                ) : (
                  <>
                    <p role="alert">
                      <Revealed text={picture.message} />
                    </p>
                    <Button onClick={picture.retry}>Try again</Button>
                  </>
                )}
              </div>
            )}
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
