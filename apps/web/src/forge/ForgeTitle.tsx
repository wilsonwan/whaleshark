import { useSourceState } from "../sessions/data";
import { PageTitle } from "../shell/PageHeader";
import { useShownNumber, type ForgeView } from "./navigation";

const names = { pullRequests: "Pull request", issues: "Issue", runs: "Run" };

/** The header's title for one item of the Forge, and the project it belongs to. */
export function ForgeTitle({ view }: { view: ForgeView }) {
  const state = useSourceState();
  const shown = useShownNumber(view);
  const number = view.tab === "runs" ? shown : view.item;
  const project = state?.projects.find((p) => p.id === view.project && p.machine === view.machine);
  return (
    <PageTitle
      title={names[view.tab] + (number === undefined ? "" : " #" + number)}
      belongsTo={project?.name}
    />
  );
}
