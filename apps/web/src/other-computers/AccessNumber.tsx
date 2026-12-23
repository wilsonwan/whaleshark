/** The number as a person reads it, in two halves. */
export const grouped = (number: string) => `${number.slice(0, 3)} ${number.slice(3)}`;

/** The number that a person compares on two devices. */
export function AccessNumber({ number, className }: { number: string; className: string }) {
  return (
    <div className={`flex justify-center rounded-card bg-fill px-4 py-4 ${className}`}>
      <span
        aria-label={`Number ${number.split("").join(" ")}`}
        role="img"
        className="text-[28px] leading-tight font-semibold tabular-nums"
      >
        {grouped(number)}
      </span>
    </div>
  );
}
