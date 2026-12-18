import { CSPProvider } from "@base-ui/react/csp-provider";
import { TooltipProvider } from "../ui/Tooltip";
import { Gallery } from "./Gallery";

export function GalleryApp() {
  return (
    <CSPProvider disableStyleElements>
      <TooltipProvider>
        <Gallery />
      </TooltipProvider>
    </CSPProvider>
  );
}
