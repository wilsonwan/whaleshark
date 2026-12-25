import { repository } from "./links";

export type GuidePage =
  | "docs/hub.md"
  | "docs/guests.md"
  | "docs/README.md"
  | "docs/get-started.md"
  | "docs/connect-a-computer.md"
  | "docs/connect-your-phone.md"
  | "docs/your-computers-everywhere.md"
  | "docs/remove-from-windows.md";

export const guideLink = (page: GuidePage) => `${repository}/blob/main/${page}`;

export function GuideLink({ page, children }: { page: GuidePage; children: string }) {
  return (
    <a
      href={guideLink(page)}
      target="_blank"
      rel="noreferrer"
      className="self-start text-small text-accent underline underline-offset-2"
    >
      {children}
    </a>
  );
}
