import type { Page } from "@whaleshark/protocol";
import { Ellipsis, History, Images, PanelRight, RotateCw } from "lucide-react";
import { useEffect, useState } from "react";
import { plainText } from "../git/paths";
import { useSource, type Outcome } from "../sessions";
import { useToolsPaneBeside } from "../shell";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem, MenuSubmenu } from "../ui/Menu";
import { Revealed } from "../ui/Revealed";
import type { Visual, Visuals } from "./visuals";

function OtherVisuals({ visuals, visual }: { visuals: Visuals; visual: Visual }) {
  const source = useSource();
  const [list, setList] = useState<Outcome<Page[]> | null>(null);
  useEffect(() => {
    let wanted = true;
    void source.listPages(visuals.session).then((next) => {
      if (wanted) setList(next);
    });
    return () => {
      wanted = false;
    };
  }, [source, visuals]);
  if (!list?.ok)
    return <MenuItem disabled>{list ? plainText(list.failure.message) : "Loading…"}</MenuItem>;
  const others = list.value.filter((page) => page.id !== visual.page);
  if (!others.length) return <MenuItem disabled>No other visuals</MenuItem>;
  return (
    <div className="max-h-(--available-height) overflow-y-auto">
      {others.map((page) => (
        <MenuItem
          key={page.id}
          disabled={page.removed}
          aria-label={plainText(page.title)}
          onClick={() => {
            const { id, title, removed, version, versions } = page;
            visuals.show({ page: id, title, removed, version, versions });
          }}
        >
          <Revealed text={page.title} />
        </MenuItem>
      ))}
    </div>
  );
}

export function VisualMenu({ visuals, visual }: { visuals: Visuals; visual: Visual }) {
  const canBeBeside = useToolsPaneBeside();
  return (
    <Menu align="end" trigger={<IconButton label="More about this visual" icon={<Ellipsis />} />}>
      {canBeBeside && !visual.beside && (
        <MenuItem icon={<PanelRight />} onClick={() => visuals.openBeside(visual)}>
          Open beside
        </MenuItem>
      )}
      {visual.earlier !== undefined && (
        <MenuItem icon={<History />} onClick={() => void visuals.goBack(visual)}>
          Go back to this one
        </MenuItem>
      )}
      <MenuItem icon={<RotateCw />} onClick={() => visuals.load(visual)}>
        Reload
      </MenuItem>
      {canBeBeside && (
        <MenuSubmenu label="Other visuals" icon={<Images />}>
          <OtherVisuals visuals={visuals} visual={visual} />
        </MenuSubmenu>
      )}
    </Menu>
  );
}
