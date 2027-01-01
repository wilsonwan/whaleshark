import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import { X } from "lucide-react";
import {
  useContext,
  useRef,
  type ReactElement,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";
import { Button } from "./Button";
import { cx } from "./classes";
import { IconButton } from "./IconButton";
import { OwnWindowBody } from "./own-window-body";
import { noted, noteReturnedFocus } from "./returned-focus";

type FocusTarget =
  | boolean
  | RefObject<HTMLElement | null>
  | (() => boolean | void | HTMLElement | null);

export interface DialogFrameProps {
  /** The control that opens the dialog. It must spread the props it receives onto its element. */
  trigger?: ReactElement;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  className: string;
  /** Names the dialog when it has no title. */
  "aria-label"?: string;
  initialFocus?: FocusTarget;
  finalFocus?: FocusTarget;
  ref?: Ref<HTMLDivElement>;
  children?: ReactNode;
}

export function DialogFrame({
  trigger,
  open,
  defaultOpen,
  onOpenChange,
  className,
  initialFocus,
  finalFocus,
  ref,
  children,
  "aria-label": ariaLabel,
}: DialogFrameProps) {
  const opener = useRef<HTMLButtonElement>(null);
  const container = useContext(OwnWindowBody);
  return (
    <BaseDialog.Root
      open={open}
      defaultOpen={defaultOpen}
      onOpenChange={(next) => {
        if (!next) noteReturnedFocus(opener.current);
        onOpenChange?.(next);
      }}
    >
      {trigger ? <BaseDialog.Trigger ref={opener} render={trigger} /> : null}
      <BaseDialog.Portal container={container}>
        <BaseDialog.Backdrop
          forceRender
          className="fixed inset-0 z-50 bg-backdrop backdrop-blur-[6px] transition-opacity duration-(--motion-fast) ease-out data-ending-style:opacity-0 data-starting-style:opacity-0"
        />
        <BaseDialog.Popup
          ref={ref}
          aria-label={ariaLabel}
          initialFocus={initialFocus}
          finalFocus={notedTarget(finalFocus)}
          className={cx("floating-layer fixed z-50 flex flex-col rounded-dialog", className)}
        >
          {children}
        </BaseDialog.Popup>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  );
}

function notedTarget(target: FocusTarget | undefined) {
  if (typeof target === "function") return noted(target);
  return typeof target === "object" ? noted(() => target.current) : target;
}

/** The dialog's title, which also names it. With `ref` it can take the focus. */
export function DialogTitle({
  ref,
  onFocus,
  className,
  children,
}: {
  ref?: Ref<HTMLHeadingElement>;
  onFocus?: () => void;
  className?: string;
  children: ReactNode;
}) {
  return (
    <BaseDialog.Title
      ref={ref}
      tabIndex={ref ? -1 : undefined}
      onFocus={onFocus}
      className={className}
    >
      {children}
    </BaseDialog.Title>
  );
}

export function DialogCloseButton() {
  return <BaseDialog.Close render={<IconButton label="Close" icon={<X />} />} />;
}

export interface DialogProps {
  /** The control that opens the dialog. It must spread the props it receives onto its element. */
  trigger?: ReactElement;
  title: ReactNode;
  showClose?: boolean;
  description?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Where focus starts. The first control in the body when missing. */
  initialFocus?: FocusTarget;
  /** Where focus goes when the dialog closes. Back to the trigger when missing. */
  finalFocus?: FocusTarget;
  size?: "secret" | "narrow" | "default" | "large" | "sheet";
}

const tabbable =
  'a[href], summary, button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

export function Dialog({
  trigger,
  title,
  showClose = true,
  description,
  children,
  footer,
  open,
  defaultOpen,
  onOpenChange,
  initialFocus: givenFocus,
  finalFocus,
  size = "default",
}: DialogProps) {
  const popup = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const initialFocus =
    givenFocus ??
    (() => body.current?.querySelector<HTMLElement>(tabbable) ?? popup.current ?? true);
  return (
    <DialogFrame
      trigger={trigger}
      open={open}
      defaultOpen={defaultOpen}
      onOpenChange={onOpenChange}
      ref={popup}
      initialFocus={initialFocus}
      finalFocus={finalFocus}
      className={cx(
        "top-1/2 left-1/2 max-h-[calc(100dvh-48px)] max-w-[calc(100vw-48px)] -translate-1/2",
        { secret: "w-110", narrow: "w-120", default: "w-130", large: "w-160", sheet: "w-180" }[
          size
        ],
      )}
    >
      <div className="flex items-center gap-3 pt-3.5 pr-3.5 pb-1.5 pl-6">
        <DialogTitle className="min-w-0 flex-1 truncate text-title">{title}</DialogTitle>
        {showClose && <DialogCloseButton />}
      </div>
      <div ref={body} className="flex min-h-0 flex-col gap-2 overflow-y-auto px-6 py-3 text-ui">
        {description ? (
          <BaseDialog.Description className="text-muted">{description}</BaseDialog.Description>
        ) : null}
        {children}
      </div>
      {footer ? <div className="flex justify-end gap-2 px-6 pt-3 pb-5">{footer}</div> : null}
    </DialogFrame>
  );
}

export function DialogClose({ children }: { children: ReactElement }) {
  return <BaseDialog.Close render={children} />;
}

export function ConfirmRemoval({
  trigger,
  title,
  action,
  onConfirm,
  children,
}: {
  trigger: ReactElement;
  title: string;
  action: string;
  onConfirm: () => void;
  children?: ReactNode;
}) {
  return (
    <Dialog trigger={trigger} title={title}>
      {children}
      <div className="flex justify-end gap-2">
        <DialogClose>
          <Button>Cancel</Button>
        </DialogClose>
        <DialogClose>
          <Button variant="danger" onClick={onConfirm}>
            {action}
          </Button>
        </DialogClose>
      </div>
    </Dialog>
  );
}
