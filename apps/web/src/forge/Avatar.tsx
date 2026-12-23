import { cx } from "../ui/classes";

export function Avatar({ login, small = false }: { login: string; small?: boolean }) {
  return (
    <span
      aria-hidden
      className={cx(
        "flex shrink-0 items-center justify-center rounded-full bg-fill-strong text-meta font-medium text-muted uppercase",
        small ? "size-5" : "size-6",
      )}
    >
      {Array.from(login)[0]}
    </span>
  );
}
