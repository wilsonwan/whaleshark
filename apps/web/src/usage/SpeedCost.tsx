import { dollars, type Figures } from "./report";

export function SpeedCost({ figures }: { figures: Figures }) {
  const { speed } = figures;
  if (!speed) return null;
  const standard = BigInt(speed.standardCostMicros);
  const fast = BigInt(speed.fastCostMicros);
  const sum = standard + fast;
  const share = sum ? Number((standard * 10000n) / sum) / 100 : 0;
  const extra = speed.extraCostMicros;
  return (
    <section className="mt-4 grid gap-2 text-small tabular-nums">
      <h3 className="font-semibold">Cost by speed{speed.partial && " · Partial"}</h3>
      <div className="flex flex-wrap justify-between gap-1">
        <span>Standard {dollars(standard)}</span>
        <span>
          Fast{" "}
          {fast === 0n && extra === null && BigInt(figures.unpricedTokens) > 0n
            ? "unpriced"
            : dollars(fast)}
        </span>
      </div>
      <div aria-hidden className="flex h-1.5 overflow-hidden rounded-full bg-bar-track">
        {sum > 0n && (
          <>
            <span style={{ width: share + "%", background: "var(--usage-input)" }} />
            <span className="flex-1" style={{ background: "var(--usage-output)" }} />
          </>
        )}
      </div>
      <div className="flex flex-wrap justify-between gap-1">
        <span>Extra for fast mode</span>
        <strong>{extra === null ? "Unknown" : dollars(BigInt(extra))}</strong>
      </div>
      <p className="text-muted">The extra is already included in the total.</p>
    </section>
  );
}
