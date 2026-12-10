import { CSPProvider } from "@base-ui/react/csp-provider";
import { TooltipProvider } from "../ui/Tooltip";
import { Gallery } from "./Gallery";

/** The gallery's own root. It is a development page, served by `pnpm dev` and never built. */
export function GalleryApp() {
  return (
    <CSPProvider disableStyleElements>
      <TooltipProvider>
        <Gallery />
      </TooltipProvider>
    </CSPProvider>
  );
}
