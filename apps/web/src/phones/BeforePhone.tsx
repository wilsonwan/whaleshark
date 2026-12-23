import { useEffect, useState } from "react";
import { permissionName, type DesktopPhones, type DoorAgreement, type DoorNeeds } from "../desktop";
import { Button } from "../ui/Button";
import { Checkbox } from "../ui/Checkbox";
import { Dialog } from "../ui/Dialog";

const title = "Add a phone";
const kept = {
  public: {
    reason: "Windows counts the network you are on as public, so it keeps phones in it out.",
    advice: "Choose this at home, not in a café. It then holds for every public network.",
  },
  organisation: {
    reason: "The network you are on belongs to an organisation, so Windows keeps phones in it out.",
    advice:
      "Ask the people who manage it first. It then holds for every network of an organisation.",
  },
};

/** Says what a phone can do on this Windows computer, and asks what Windows needs, before a code. */
export function BeforePhone({
  phones,
  onAgree,
  onClose,
}: {
  phones: DesktopPhones;
  onAgree: (agreement: DoorAgreement) => void;
  onClose: () => void;
}) {
  const [needs, setNeeds] = useState<DoorNeeds>();
  const [asked, setAsked] = useState(0);
  const [letIn, setLetIn] = useState(false);
  useEffect(() => {
    let active = true;
    void phones.needs().then((next) => {
      if (active) setNeeds(next);
    });
    return () => {
      active = false;
    };
  }, [phones, asked]);
  if (!needs)
    return (
      <Dialog open title={title} onOpenChange={onClose}>
        <p role="status">Looking at the firewall of Windows…</p>
      </Dialog>
    );
  if ("message" in needs)
    return (
      <Dialog
        open
        title={title}
        onOpenChange={onClose}
        footer={
          <>
            <Button onClick={onClose}>Close</Button>
            <Button
              variant="primary"
              onClick={() => {
                setNeeds(undefined);
                setAsked(asked + 1);
              }}
            >
              Try again
            </Button>
          </>
        }
      >
        <p role="alert" className="wrap-anywhere">
          {needs.message}
        </p>
      </Dialog>
    );
  const { permission, blocked, network } = needs;
  return (
    <Dialog
      open
      title={title}
      onOpenChange={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            onClick={() =>
              onAgree({ ...(letIn && network && { network }), unblock: blocked === true })
            }
          >
            Continue
          </Button>
        </>
      }
    >
      <p>
        A phone that you let in can do everything here that this app can. Agents can change
        everything in Linux, reach your Windows files and start Windows programs. Add only your own
        phone.
      </p>
      <p>The phone can connect only while Whaleshark runs on this computer.</p>
      {network ? (
        <div className="flex flex-col gap-2.5 rounded-card bg-fill px-3.5 py-3">
          <p>{kept[network].reason}</p>
          <Checkbox
            checked={letIn}
            onCheckedChange={setLetIn}
            label="Phones on this network may connect too"
            description={kept[network].advice}
          />
        </div>
      ) : null}
      {blocked ? (
        <p>Windows has a rule that blocks Whaleshark, and continuing turns it off.</p>
      ) : null}
      {permission || letIn ? (
        <p>
          Windows asks for permission next, so that its firewall lets phones through to Whaleshark.{" "}
          {permissionName} Press Yes there.
        </p>
      ) : null}
    </Dialog>
  );
}
