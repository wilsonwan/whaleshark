import { useSourceState } from "../sessions/data";
import { SettingsGroup, SettingsPageBody, SettingsRow } from "./SettingsGroup";

function sessionCount(count: number) {
  if (count === 0) return "No sessions";
  return count === 1 ? "1 session" : `${count} sessions`;
}

/** The projects, by name, with their folders and how many sessions are not archived. Read only. */
export function ProjectsPage() {
  const state = useSourceState();
  const projects = [...(state?.projects ?? [])].sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
  );
  if (projects.length === 0) {
    return <p className="text-muted">No projects</p>;
  }
  const sessions = state?.sessions ?? [];
  return (
    <SettingsPageBody>
      <SettingsGroup title="Projects">
        {projects.map((project) => (
          <SettingsRow
            key={project.id}
            name={project.name}
            description={<span className="font-code text-code">{project.path}</span>}
            control={() => (
              <span className="text-small text-muted">
                {sessionCount(
                  sessions.filter(
                    (session) => session.project === project.id && session.archivedAt === null,
                  ).length,
                )}
              </span>
            )}
          />
        ))}
      </SettingsGroup>
    </SettingsPageBody>
  );
}
