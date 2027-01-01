import { LockKeyhole } from "lucide-react";

export function SecretLock() {
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute z-10 bg-sheet before:invisible before:content-['🔒']"
    >
      <LockKeyhole className="absolute inset-0 m-auto size-full text-green-600" />
    </span>
  );
}
