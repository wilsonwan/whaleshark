import { projectTrusts, trustNames, type ProjectTrust } from "../permissions";
import { useSource } from "../sessions";
import { Select } from "../ui/SearchSelect";
import { useSelectAction } from "../ui/useSelectAction";

const trustItems = projectTrusts.map((trust) => ({ value: trust, label: trustNames[trust] }));

type TrustItems = readonly { value: ProjectTrust; label: string }[];

export function TrustSelect({
  project,
  trust,
  items = trustItems,
  label = "Trust",
  nameId,
  onFailure,
}: {
  project: string;
  trust: ProjectTrust;
  items?: TrustItems;
  label?: string;
  nameId: string | undefined;
  onFailure: (message: string | null) => void;
}) {
  const source = useSource();
  const { busy, wrapper, run } = useSelectAction();
  return (
    <div ref={wrapper} className="@container w-32 shrink-0">
      <Select
        aria-label={label}
        aria-describedby={nameId}
        aria-busy={busy || undefined}
        items={items}
        value={trust}
        disabled={busy}
        onValueChange={(next) => {
          onFailure(null);
          void run(() => source.setProjectTrust(project, next)).then((outcome) => {
            if (!outcome.ok) onFailure(outcome.failure.message);
          });
        }}
      />
    </div>
  );
}
