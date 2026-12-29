/** Marks the way to New session while something there went wrong that nobody has seen yet. */
export function StartsMark({ label }: { label: string }) {
  return (
    <>
      <span aria-hidden data-starts-mark className="size-1.5 shrink-0 rounded-full bg-error" />
      <span className="ml-auto flex h-full items-center text-small whitespace-nowrap text-error">
        {label}
      </span>
    </>
  );
}
