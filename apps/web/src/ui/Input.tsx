import { Input as BaseInput } from "@base-ui/react/input";
import { cx, disabledLook } from "./classes";

export interface InputProps extends Omit<BaseInput.Props, "className"> {
  /** Monospaced, for paths and commands. */
  mono?: boolean;
  className?: string;
}

export function Input({ mono = false, className, ...props }: InputProps) {
  return (
    <BaseInput
      {...props}
      className={cx(
        "h-7 w-full min-w-0 rounded-md border border-line bg-elevated px-2 text-primary transition-colors",
        "placeholder:text-subtle focus:border-line-strong",
        mono ? "font-code text-code" : "text-small",
        disabledLook,
        className,
      )}
    />
  );
}
