import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import { X } from "lucide-react";
import { useRef, type ReactElement, type ReactNode } from "react";
import { IconButton } from "./IconButton";

export interface DialogProps {
  /** The control that opens the dialog. It must spread the props it receives onto its element. */
  trigger?: ReactElement;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  /** Actions shown at the bottom, such as buttons. */
  footer?: ReactNode;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
}

const tabbable =
  'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

export function Dialog({
  trigger,
  title,
  description,
  children,
  footer,
  open,
  defaultOpen,
  onOpenChange,
}: DialogProps) {
  const popup = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  // Focus starts on the first control in the body, so the close button's tooltip stays shut.
  // A dialog with no control in its body takes focus itself.
  const initialFocus = () =>
    body.current?.querySelector<HTMLElement>(tabbable) ?? popup.current ?? true;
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
          ref={popup}
          initialFocus={initialFocus}
          className="floating-layer fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100dvh-48px)] w-130 max-w-[calc(100vw-48px)] -translate-1/2 flex-col rounded-lg"
        >
          <div className="flex items-center gap-3 border-b border-line py-2.5 pr-2.5 pl-5">
            <BaseDialog.Title className="min-w-0 flex-1 truncate text-title">
              {title}
            </BaseDialog.Title>
            <BaseDialog.Close render={<IconButton label="Close" icon={<X />} />} />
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
        </BaseDialog.Popup>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  );
}

/** Closes the dialog it is in, such as a Cancel or Save button in the footer. */
export function DialogClose({ children }: { children: ReactElement }) {
  return <BaseDialog.Close render={children} />;
}
