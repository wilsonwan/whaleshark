import { useId } from "react";
import { OTPField } from "@base-ui/react/otp-field";
import { cx, fieldLook } from "./classes";

export interface CodeFieldProps {
  label: string;
  /** How many digits the code has. */
  length: number;
  value: string;
  /** Takes nothing for now, and keeps the focus. */
  readOnly?: boolean;
  onValueChange: (value: string) => void;
  /** Called with the whole code, once its last digit is there. */
  onValueComplete: (value: string) => void;
}

/** One box for each digit of a code. */
export function CodeField({ label, length, ...field }: CodeFieldProps) {
  const id = useId();
  return (
    <>
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <OTPField.Root {...field} id={id} length={length} autoComplete="off" className="flex gap-1.5">
        {Array.from({ length }, (_, index) => (
          <OTPField.Input
            key={index}
            aria-label={index === 0 ? undefined : `Digit ${index + 1} of ${length}`}
            className={cx(
              "h-10 w-9 text-center font-code text-code read-only:text-muted",
              fieldLook,
            )}
          />
        ))}
      </OTPField.Root>
    </>
  );
}
