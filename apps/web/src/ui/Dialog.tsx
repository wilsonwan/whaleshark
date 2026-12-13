import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import { X } from "lucide-react";
import { useRef, type ReactElement, type ReactNode, type RefObject } from "react";
import { cx } from "./classes";
import { IconButton } from "./IconButton";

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
  /** Where the floating layer sits and how large it is. */
  className: string;
  /** Names the dialog when it has no title. */
  "aria-label"?: string;
  initialFocus?: FocusTarget;
  finalFocus?: FocusTarget;
  ref?: RefObject<HTMLDivElement | null>;
  children?: ReactNode;
}

/**
  A modal floating layer over the backdrop, with no layout of its own. The Dialog below and
  larger windows, such as settings and the command palette, are built on it.
*/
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
  return (
    <BaseDialog.Root
      open={open}
      defaultOpen={defaultOpen}
      onOpenChange={onOpenChange ? (next) => onOpenChange(next) : undefined}
    >
      {trigger ? <BaseDialog.Trigger render={trigger} /> : null}
      <BaseDialog.Portal>
        <BaseDialog.Backdrop className="fixed inset-0 z-50 bg-backdrop transition-opacity duration-(--motion-fast) ease-out data-ending-style:opacity-0 data-starting-style:opacity-0" />
        <BaseDialog.Popup
          ref={ref}
          aria-label={ariaLabel}
          initialFocus={initialFocus}
          finalFocus={finalFocus}
          className={cx("floating-layer fixed z-50 flex flex-col rounded-lg", className)}
        >
          {children}
        </BaseDialog.Popup>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  );
}

/** The dialog's title, which also names it. */
export function DialogTitle({ className, children }: { className?: string; children: ReactNode }) {
  return <BaseDialog.Title className={className}>{children}</BaseDialog.Title>;
}

/** The close icon button in a dialog's header. */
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
  /** Actions shown at the bottom, such as buttons. */
  footer?: ReactNode;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Where focus starts. The first control in the body when missing. */
  initialFocus?: FocusTarget;
  /** Where focus goes when the dialog closes. Back to the trigger when missing. */
  finalFocus?: FocusTarget;
  /** Large is wider, for a dialog that holds a list to browse. */
  size?: "default" | "large";
}

const tabbable =
  'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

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
  // Focus starts on the first control in the body, so the close button's tooltip stays shut.
  // A dialog with no control in its body takes focus itself.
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
        size === "large" ? "w-160" : "w-130",
      )}
    >
      <div className="flex items-center gap-3 border-b border-line py-2.5 pr-2.5 pl-5">
        <DialogTitle className="min-w-0 flex-1 truncate text-title">{title}</DialogTitle>
        {showClose && <DialogCloseButton />}
      </div>
      <div ref={body} className="flex min-h-0 flex-col gap-3 overflow-y-auto p-5 text-ui">
        {description ? (
          <BaseDialog.Description className="text-muted">{description}</BaseDialog.Description>
        ) : null}
        {children}
      </div>
      {footer ? (
        <div className="flex justify-end gap-2 border-t border-line px-5 py-3">{footer}</div>
      ) : null}
    </DialogFrame>
  );
}

/** Closes the dialog it is in, such as a Cancel or Save button in the footer. */
export function DialogClose({ children }: { children: ReactElement }) {
  return <BaseDialog.Close render={children} />;
}
