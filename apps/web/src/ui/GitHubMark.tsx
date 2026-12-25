import github from "@lobehub/icons-static-svg/icons/github.svg";

export function GitHubMark({ className = "size-4" }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={`inline-block bg-current ${className}`}
      style={{ mask: `url("${github}") center / contain no-repeat` }}
    />
  );
}
