import { isMachineIcon, maxAccessComputers, type ListedComputer } from "@whaleshark/protocol";
import { Ellipsis } from "lucide-react";
import { useState } from "react";
import { iconChoices } from "../machines";
import { Button } from "../ui/Button";
import { Dialog, DialogClose } from "../ui/Dialog";
import { Menu, MenuItem, MenuSeparator } from "../ui/Menu";
import { ConnectDialog } from "./ConnectDialog";
import { useListedComputers, useOtherComputers } from "./context";

const canConnect = ({ closed, addresses }: ListedComputer) => !closed && addresses.length > 0;

/**
 * The person's computers that this device does not use yet, and what can be done with them.
 * `onPassword` is for one the person wants to sign in to by hand.
 */
export function useYourOtherComputers(onPassword: (computer: ListedComputer) => void) {
  const others = useOtherComputers();
  const listed = useListedComputers();
  const [connecting, setConnecting] = useState<readonly ListedComputer[]>();
  const [forgetting, setForgetting] = useState<ListedComputer>();
  const open = listed.filter(canConnect);
  return {
    count: listed.length,
    connectAll:
      open.length > 1 ? (
        <Button onClick={() => setConnecting(open.slice(0, maxAccessComputers))}>
          Connect all
        </Button>
      ) : null,
    rows: listed.map((computer) => (
      <ComputerRow
        key={computer.id}
        computer={computer}
        sharesItsName={listed.some(({ id, name }) => name === computer.name && id !== computer.id)}
        onConnect={() => setConnecting([computer])}
        onHide={() => others?.hide(computer.id)}
        onForget={() => setForgetting(computer)}
      />
    )),
    dialogs: (
      <>
        {connecting ? (
          <ConnectDialog
            computers={connecting}
            onPassword={(computer) => {
              setConnecting(undefined);
              onPassword(computer);
            }}
            onClose={() => setConnecting(undefined)}
          />
        ) : null}
        {forgetting ? (
          <ForgetDialog computer={forgetting} onClose={() => setForgetting(undefined)} />
        ) : null}
      </>
    ),
  };
}

function ComputerRow({
  computer,
  sharesItsName,
  onConnect,
  onHide,
  onForget,
}: {
  computer: ListedComputer;
  sharesItsName: boolean;
  onConnect: () => void;
  onHide: () => void;
  onForget: () => void;
}) {
  const { name, icon, closed, user, addresses } = computer;
  const { Icon } = iconChoices[isMachineIcon(icon) ? icon : "server"];
  const address = sharesItsName && addresses[0] ? `${user}@${addresses[0].address}` : undefined;
  return (
    <div role="group" aria-label={name} className="action-row flex flex-col gap-1 px-3.5 py-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <Icon aria-hidden className="size-4 shrink-0 stroke-[1.75] text-muted" />
        <span className="min-w-0 flex-1 text-ui font-medium wrap-anywhere">{name}</span>
        {canConnect(computer) ? <Button onClick={onConnect}>Connect</Button> : null}
        <Menu
          align="end"
          trigger={
            <Button aria-label={`Actions for ${name}`}>
              <Ellipsis className="size-4" />
            </Button>
          }
        >
          <MenuItem onClick={onHide}>Hide</MenuItem>
          <MenuSeparator />
          <MenuItem onClick={onForget}>Forget everywhere…</MenuItem>
        </Menu>
      </div>
      {(closed ?? address) ? (
        <p className="text-small text-muted wrap-anywhere">{closed ?? address}</p>
      ) : null}
    </div>
  );
}

function ForgetDialog({ computer, onClose }: { computer: ListedComputer; onClose: () => void }) {
  const others = useOtherComputers();
  const { id, name } = computer;
  return (
    <Dialog
      open
      onOpenChange={onClose}
      title={`Forget ${name} everywhere?`}
      description={`${name} goes off this list on all your devices. It comes back when you connect to it again.`}
      footer={
        <>
          <DialogClose>
            <Button>Cancel</Button>
          </DialogClose>
          <Button
            variant="primary"
            onClick={() => {
              others?.forget(id);
              onClose();
            }}
          >
            Forget
          </Button>
        </>
      }
    >
      <p className="wrap-anywhere">
        This takes nobody’s access away. A device that is connected to {name} stays connected. To
        take access away, remove the device under {name} in Connections.
      </p>
    </Dialog>
  );
}
