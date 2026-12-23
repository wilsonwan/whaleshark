import { isMachineIcon, maxAccessComputers, type ListedComputer } from "@whaleshark/protocol";
import { Ellipsis } from "lucide-react";
import { useId, useState } from "react";
import { iconChoices, sshAddress } from "../machines";
import { Button } from "../ui/Button";
import { Dialog, DialogClose } from "../ui/Dialog";
import { Detail, FoldButton } from "../ui/FoldedRow";
import { IconButton } from "../ui/IconButton";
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
  onConnect,
  onHide,
  onForget,
}: {
  computer: ListedComputer;
  onConnect: () => void;
  onHide: () => void;
  onForget: () => void;
}) {
  const { name, icon, closed, user, addresses } = computer;
  const { Icon } = iconChoices[isMachineIcon(icon) ? icon : "server"];
  const [first] = addresses;
  const way =
    first &&
    sshAddress({
      host: first.address,
      user,
      ...(first.port !== 22 && { port: first.port }),
    });
  const [expanded, expand] = useState(false);
  const details = useId();
  return (
    <div role="group" aria-label={name} className="flex flex-col">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3.5 py-1.5">
        <FoldButton
          expanded={expanded}
          controls={details}
          icon={<Icon aria-hidden className="size-4 shrink-0 stroke-[1.75] text-muted" />}
          onToggle={() => expand(!expanded)}
        >
          <span className="text-ui">{name}</span>
          {way && !closed ? <span className="text-small text-muted">{way}, over SSH</span> : null}
        </FoldButton>
        {canConnect(computer) ? <Button onClick={onConnect}>Connect</Button> : null}
        <Menu
          align="end"
          trigger={<IconButton label={`Actions for ${name}`} icon={<Ellipsis />} />}
        >
          <MenuItem onClick={onHide}>Hide</MenuItem>
          <MenuSeparator />
          <MenuItem onClick={onForget}>Forget everywhere…</MenuItem>
        </Menu>
      </div>
      {expanded ? (
        <dl id={details} className="flex flex-col gap-1 pr-3.5 pb-3 pl-9.5 text-small">
          <Detail term="User">{user}</Detail>
          <Detail term={addresses.length > 1 ? "Addresses" : "Address"}>
            {addresses.length
              ? addresses.map(({ address, port }) => (
                  <div key={`${address} ${port}`}>
                    {port === 22 ? address : `${address}, port ${port}`}
                  </div>
                ))
              : "None that this device can reach"}
          </Detail>
        </dl>
      ) : null}
      {closed ? (
        <p className="pr-3.5 pb-1.5 pl-9.5 text-small text-muted wrap-anywhere">{closed}</p>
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
        take access away, open Connections and remove the device from {name}, under Phones.
      </p>
    </Dialog>
  );
}
