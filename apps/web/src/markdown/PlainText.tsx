import { useContext } from "react";
import { Revealed } from "../ui/Revealed";
import { ProjectLinkContext } from "./Markdown";
import { projectPieces } from "./project-link";

/** A message that is not read as Markdown. Only the links to projects in it are more than text. */
export function PlainText({ text }: { text: string }) {
  const ProjectLink = useContext(ProjectLinkContext);
  if (!ProjectLink) return <Revealed text={text} controls />;
  return projectPieces(text).map(({ text: words, project }, index) =>
    project === null ? (
      <Revealed key={index} text={words} controls />
    ) : (
      <ProjectLink key={index} id={project} isBare>
        {words}
      </ProjectLink>
    ),
  );
}
