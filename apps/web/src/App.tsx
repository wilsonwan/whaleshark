import { CSPProvider } from "@base-ui/react/csp-provider";
import { Gallery } from "./gallery/Gallery";
import { TooltipProvider } from "./ui/Tooltip";

export function App() {
  return (
    // The content security policy allows no inline style elements. style.css holds their rules.
    <CSPProvider disableStyleElements>
      <TooltipProvider>
        <Gallery />
      </TooltipProvider>
    </CSPProvider>
  );
}
