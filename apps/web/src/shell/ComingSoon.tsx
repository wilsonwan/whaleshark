import { comingSoon, type ComingSoonFeature } from "./coming-soon";

export function ComingSoon({ feature }: { feature: ComingSoonFeature }) {
  const { name, icon: Icon } = comingSoon[feature];
  return (
    <section
      aria-label={name}
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-4 text-center"
    >
      <Icon aria-hidden className="size-8 stroke-[1.5] text-muted" />
      <h1 className="text-title">{name}</h1>
      <p className="text-muted">Coming soon</p>
    </section>
  );
}
