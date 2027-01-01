import {
  Check,
  Eraser,
  GripHorizontal,
  MousePointer2,
  Paintbrush,
  Pencil,
  SquareDashed,
  Undo2,
  X,
} from "lucide-react";
import { useLayoutEffect, useRef, useState, useSyncExternalStore, type MouseEvent } from "react";
import { activeRecording, DictatedField, finishBeforeSend } from "../composer";
import type { Session } from "../sessions";
import { IconButton } from "../ui/IconButton";
import { anchor, rectangle, touched, type BrowserMark, type Box, type Place } from "./page-note";
import { StylePanel } from "./StylePanel";

const tools = { Pick: MousePointer2, Box: SquareDashed, Draw: Pencil, Erase: Eraser };
type Tool = keyof typeof tools;
const clamp = (n: number, max = 1) => Math.max(0, Math.min(n, max));
function at(event: MouseEvent<HTMLButtonElement>) {
  const r = event.currentTarget.getBoundingClientRect();
  if (!r.width || !r.height || (event.type === "click" && !event.detail)) return { x: 0.5, y: 0.5 };
  return {
    x: clamp((event.clientX - r.left) / r.width),
    y: clamp((event.clientY - r.top) / r.height),
  };
}
const percent = (n: number) => n * 100 + "%";
function Outline({ box, label }: { box: Box; label?: string }) {
  if (!box.width || !box.height) return null;
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute rounded-row border-2 border-mark bg-mark/10"
      style={{
        left: percent(box.x),
        top: percent(box.y),
        width: percent(box.width),
        height: percent(box.height),
      }}
    >
      {label && (
        <span
          className="absolute left-0 max-w-36 truncate rounded-row bg-mark px-1 text-small font-medium text-mark-fg"
          style={box.y < 0.08 ? { top: 0 } : { bottom: "100%" }}
        >
          {label}
        </span>
      )}
    </div>
  );
}
function Stroke({ places }: { places: Place[] }) {
  return (
    <svg
      aria-hidden
      className="pointer-events-none absolute inset-0 size-full stroke-mark"
      viewBox="0 0 1 1"
      preserveAspectRatio="none"
    >
      <polyline
        fill="none"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
        points={places.map((p) => p.x + "," + p.y).join(" ")}
      />
    </svg>
  );
}
interface Props {
  session: Session;
  mark: BrowserMark;
  canAdd: boolean;
  close: () => void;
  add: () => Promise<void>;
  changed: () => void;
}
export function MarkPage(props: Props) {
  const { mark, changed } = props;

  const [tool, setTool] = useState<Tool>(mark.live || mark.legacy ? "Pick" : "Draw");
  const [hover, setHover] = useState<Box>();
  const [path, setPath] = useState<Place[]>([]);
  const request = useRef(0);
  const live = mark.live;
  useLayoutEffect(() => {
    if (!live) return;
    const timer = setInterval(() => {
      if (!mark.busy && !mark.adding)
        mark.enqueue(async () => {
          await mark.update({ kind: "refresh" });
        });
    }, 250);
    return () => clearInterval(timer);
  }, [mark, live]);
  function clear() {
    request.current++;
    setHover(undefined);
    setPath([]);
  }
  async function look(p: Place) {
    const id = ++request.current;
    const hit = live ? (await live({ kind: "hover", ...p }))?.hit : await mark.legacy?.(p);
    if (request.current !== id) return;
    if (hit === "changed") return changed();
    setHover(hit ?? undefined);
  }
  function pick(place: Place) {
    clear();
    mark.enqueue(async () => {
      if (live) {
        await mark.update({ kind: "pick", ...place });
        return;
      }
      if (!mark.legacy) return;
      const hit = await mark.legacy(place);
      if (!mark.legacy) return;
      if (hit === "changed") return changed();
      if (!hit) {
        mark.error = "Choose another place on the page.";
        return;
      }
      if (mark.elements.some((e) => e.selector === hit.selector)) return;
      mark.error = "";
      mark.replace([
        ...mark.marks,
        { element: { ...hit, id: mark.history.length + 1, changes: [] } },
      ]);
    });
  }
  function erase(p: Place, r: DOMRect) {
    const hit = touched(mark.marks, p, r.width, r.height);
    if (!hit) return;
    mark.edit((marks) => {
      const next = marks.filter((m) =>
        "element" in hit && "element" in m ? m.element.id !== hit.element.id : m !== hit,
      );
      return next.length === marks.length ? undefined : next;
    });
  }
  const recovered = !live && !mark.legacy;
  useLayoutEffect(() => {
    if (recovered && tool === "Pick") setTool("Draw");
  }, [recovered, tool]);
  return (
    <div className="relative size-full overflow-hidden select-none">
      <img
        src={mark.frame}
        alt="Page to mark"
        draggable={false}
        className="size-full"
        onLoad={({ currentTarget }) => {
          const { naturalWidth: width, naturalHeight: height } = currentTarget;
          if (mark.size || !width || !height) return;
          mark.size = { width, height };
          mark.changed();
        }}
      />
      {hover && tool === "Pick" && <Outline box={hover} />}
      {mark.elements.map((e, i) => (
        <Outline key={e.id} box={e} label={`${i + 1} · ${e.role}`} />
      ))}
      {mark.marks.map((m, i) =>
        "region" in m ? (
          <Outline key={i} box={m.region} />
        ) : "drawing" in m ? (
          <Stroke key={i} places={m.drawing} />
        ) : null,
      )}
      {path.length > 0 &&
        (tool === "Box" ? (
          <Outline box={rectangle(path[0]!, path.at(-1)!)} />
        ) : (
          <Stroke places={path} />
        ))}
      <button
        type="button"
        aria-label="Mark a place"
        disabled={mark.adding}
        className="absolute inset-0 touch-none cursor-crosshair"
        onContextMenu={(event) => event.preventDefault()}
        onMouseMove={(event) => {
          if (tool === "Pick" && !recovered) void look(at(event));
        }}
        onMouseLeave={() => {
          request.current++;
          setHover(undefined);
        }}
        onClick={(event) => {
          if (tool === "Pick") pick(at(event));
          if (tool === "Erase" && event.detail === 0)
            erase(at(event), event.currentTarget.getBoundingClientRect());
        }}
        onPointerDown={(event) => {
          if (event.button !== 0 || event.isPrimary === false || tool === "Pick") return;
          event.preventDefault();
          event.currentTarget.setPointerCapture?.(event.pointerId);
          if (tool === "Erase") erase(at(event), event.currentTarget.getBoundingClientRect());
          else setPath([at(event)]);
        }}
        onPointerCancel={clear}
        onPointerMove={(event) => {
          if (!path.length || event.isPrimary === false) return;
          const p = at(event);
          setPath((prev) => (tool === "Box" ? [prev[0]!, p] : [...prev, p]));
        }}
        onPointerUp={(event) => {
          if (!path.length || event.isPrimary === false) return;
          const end = at(event);
          if (tool === "Box") {
            const region = rectangle(path[0]!, end);
            if (region.width && region.height) {
              if (live)
                mark.enqueue(async () => {
                  await mark.update({ kind: "box", ...region });
                });
              else mark.edit((marks) => [...marks, { region }]);
            }
          } else if (tool === "Draw") mark.edit((marks) => [...marks, { drawing: [...path, end] }]);
          clear();
        }}
      />
      <div
        role="toolbar"
        aria-label="Mark page"
        className="floating-layer absolute top-2 z-10 left-1/2 flex max-w-full -translate-x-1/2 gap-1 overflow-x-auto rounded-card p-1"
      >
        {(Object.keys(tools) as Tool[]).map((name) => {
          const Icon = tools[name];
          return (
            <IconButton
              key={name}
              label={name}
              icon={<Icon />}
              pressed={name === tool}
              disabled={mark.adding || (recovered && name === "Pick")}
              onPressedChange={() => {
                clear();
                setTool(name);
              }}
            />
          );
        })}
        <IconButton
          label="Undo"
          icon={<Undo2 />}
          disabled={mark.adding || !mark.history.length}
          onClick={() => mark.edit(() => mark.history.at(-1), true)}
        />
        {!mark.marks.length && <IconButton label="Cancel" icon={<X />} onClick={props.close} />}
      </div>
      {mark.marks.length > 0 && <PageNote {...props} />}
      {mark.error && (
        <p
          role="alert"
          className="pointer-events-none absolute inset-x-0 bottom-0 bg-sheet p-2 text-error"
        >
          {mark.error}
        </p>
      )}
    </div>
  );
}

function PageNote({ session, mark, canAdd, add, close }: Props) {
  const { comment, adding } = mark;
  const { text } = useSyncExternalStore(comment.subscribe, comment.read);
  const disabled = !canAdd || adding || (!text.trim() && !activeRecording(comment));
  const submit = () => {
    if (!disabled) finishBeforeSend(comment, session.agent, () => void add());
  };
  const label = "What should be different here?";
  const field = useRef<HTMLTextAreaElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<Place | null>(null);
  const [style, setStyle] = useState(false);
  const [position, setPosition] = useState<Place>();
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const node = box.current!;
    function measure() {
      setHeight(node.offsetHeight);
    }
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const first = anchor(mark.marks[0]!);
  useLayoutEffect(() => {
    field.current?.focus();
  }, []);
  const limit = (v: number, unit: string, size: string) =>
    `clamp(0px, ${v}${unit}, max(0px, 100% - ${size}))`;
  const open = style && !!mark.live && !!mark.elements.length;

  return (
    <div
      ref={box}
      role="group"
      aria-label="Page note"
      className="floating-layer absolute flex max-h-[calc(100%-3rem)] w-[320px] max-w-full flex-col gap-1 overflow-y-auto rounded-card p-2"
      style={{
        left: position ? limit(position.x, "px", "320px") : limit(first.x * 100, "%", "320px"),
        top: `clamp(3rem, ${position ? position.y + "px" : percent(first.y) + " + 2rem"}, max(0px, 100% - ${height}px))`,
      }}
    >
      <div className="flex shrink-0 items-center gap-1">
        <button
          type="button"
          aria-label="Move note"
          className="flex h-7 flex-1 touch-none cursor-move items-center justify-center text-muted"
          onPointerDown={(event) => {
            const node = box.current!;
            drag.current = {
              x: event.clientX - node.offsetLeft,
              y: event.clientY - node.offsetTop,
            };
            event.currentTarget.setPointerCapture?.(event.pointerId);
          }}
          onPointerMove={(event) => {
            if (!drag.current) return;
            const node = box.current!,
              parent = node.parentElement!;
            setPosition({
              x: clamp(event.clientX - drag.current.x, parent.clientWidth - node.offsetWidth),
              y: clamp(event.clientY - drag.current.y, parent.clientHeight - node.offsetHeight),
            });
          }}
          onPointerUp={() => {
            drag.current = null;
          }}
          onPointerCancel={() => {
            drag.current = null;
          }}
        >
          <GripHorizontal aria-hidden className="size-4" />
        </button>
        <IconButton
          label="Style"
          icon={<Paintbrush />}
          pressed={open}
          disabled={adding || !mark.live || !mark.elements.length}
          onPressedChange={setStyle}
        />
        <IconButton label="Add to message" icon={<Check />} disabled={disabled} onClick={submit} />
        <IconButton label="Cancel" icon={<X />} disabled={adding} onClick={close} />
      </div>
      <DictatedField
        note
        fieldRef={field}
        session={session.id}
        draft={comment}
        label={label}
        placeholder={label}
        disabled={adding}
        onEnter={submit}
      />
      {open && <StylePanel mark={mark} />}
    </div>
  );
}
