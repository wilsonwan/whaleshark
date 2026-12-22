import { Input as BaseInput } from "@base-ui/react/input";
import { cx, disabledLook, fieldLook } from "./classes";

export interface InputProps extends Omit<BaseInput.Props, "className"> {
  mono?: boolean;
  className?: string;
}

export function Input({ mono = false, className, ...props }: InputProps) {
  return (
    <BaseInput
      {...props}
      className={cx(
        "h-8.5 w-full min-w-0 px-3",
        fieldLook,
        mono ? "font-code text-code" : "text-ui",
        disabledLook,
        className,
      )}
    />
  );
}
