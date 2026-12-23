import { MonitorSmartphone } from "lucide-react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "../ui/Button";
import { NeedsYouCard } from "../ui/NeedsYouCard";
import { AccessNumber } from "./AccessNumber";
import type { AccessCard } from "./answering";
import { useAccessCards, useOtherComputers } from "./context";
import { namesText } from "./words";

const strayPressMs = 1000;

/** The devices that ask to be let in, over whatever the window shows. */
export function AccessCards() {
  const cards = useAccessCards();
  if (!cards.length) return null;
  return createPortal(
    <div className="no-drag pointer-events-none fixed top-4 right-0 z-60 flex max-h-[calc(100dvh-16px)] w-118 max-w-full flex-col gap-2 overflow-y-auto py-10 pr-4 pl-12">
      {cards.map((card) => (
        <Card key={card.id} card={card} />
      ))}
    </div>,
    document.body,
  );
}

function Card({ card: { id, name, number, computers, step, problems } }: { card: AccessCard }) {
  const answering = useOtherComputers()?.answering;
  const [isReady, setReady] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setReady(true), strayPressMs);
    return () => clearTimeout(timer);
  }, []);
  const there = namesText(computers);
  const isWaiting = step === "letting-in" || !isReady;
  return (
    <NeedsYouCard
      role="alert"
      className="floating-layer pointer-events-auto shrink-0"
      icon={<MonitorSmartphone />}
      title={`${name} wants to use ${there}`}
      actions={
        step === "failed" ? (
          <Button onClick={() => answering?.dismiss(id)}>Close</Button>
        ) : (
          <>
            <Button disabled={isWaiting} onClick={() => void answering?.answer(id, false)}>
              Don’t let in
            </Button>
            <Button
              variant="primary"
              disabled={isWaiting}
              onClick={() => void answering?.answer(id, true)}
            >
              Let in
            </Button>
          </>
        )
      }
    >
      {step === "failed" ? (
        <ul className="flex flex-col gap-1 text-error wrap-anywhere">
          {problems.map((problem) => (
            <li key={problem.name}>
              {name} was not let in at {problem.name}. {problem.message}
            </li>
          ))}
        </ul>
      ) : (
        <>
          <AccessNumber number={number} className="bg-sheet" />
          <p className="wrap-anywhere">
            Let it in only if you asked for this and {name} shows the same number. It can then do
            everything on {there} that you can.
          </p>
        </>
      )}
    </NeedsYouCard>
  );
}
