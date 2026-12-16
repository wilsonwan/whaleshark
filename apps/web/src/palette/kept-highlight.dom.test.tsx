import { act, render } from "@testing-library/react";
import { useLayoutEffect, useRef, useState } from "react";
import { expect, test, vi } from "vite-plus/test";
import { useKeptHighlight } from "./kept-highlight";

interface ListControls {
  moveOnItsOwn: (index: number) => void;
}

type Announce = (key: string | null, reason: string) => void;

function Announcer({ announce }: { announce: () => void }) {
  useLayoutEffect(announce);
  return null;
}

function FakeList({
  keys,
  takesPointer,
  announcesFirst = true,
  controls,
  noted,
}: {
  keys: string[];
  takesPointer: boolean;
  announcesFirst?: boolean;
  controls: ListControls;
  noted: Announce;
}) {
  const list = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);
  const highlighted = useKeptHighlight(list, "query");
  controls.moveOnItsOwn = setActive;
  const announce = () => {
    noted(keys[active] ?? null, "none");
    highlighted(keys[active] ?? null, "none");
  };
  useLayoutEffect(() => {
    if (!announcesFirst) announce();
  });
  return (
    <div ref={list}>
      {announcesFirst ? <Announcer announce={announce} /> : null}
      {keys.map((key, index) => (
        <div
          key={key}
          data-key={key}
          data-highlighted={index === active ? "" : undefined}
          onMouseMove={() => {
            if (!takesPointer) return;
            setActive(index);
            highlighted(key, "pointer");
          }}
        />
      ))}
    </div>
  );
}

function shown(container: HTMLElement) {
  return container.querySelector<HTMLElement>("[data-highlighted]")?.dataset.key;
}

test.each([true, false])(
  "a list that announces its own highlight on every render, and will not take the kept one back, settles on its own highlight (announced before the palette looks: %s)",
  (announcesFirst) => {
    const controls: ListControls = { moveOnItsOwn: () => {} };
    const noted = vi.fn<Announce>();
    const { container } = render(
      <FakeList
        keys={["a", "b", "c"]}
        takesPointer={false}
        announcesFirst={announcesFirst}
        controls={controls}
        noted={noted}
      />,
    );
    noted.mockClear();
    act(() => controls.moveOnItsOwn(1));
    expect(shown(container)).toBe("b");
    expect(noted.mock.calls.length).toBeLessThan(5);
  },
);

test.each([true, false])(
  "a list that moves its highlight on its own is moved back to the kept item (announced before the palette looks: %s)",
  (announcesFirst) => {
    const controls: ListControls = { moveOnItsOwn: () => {} };
    const { container } = render(
      <FakeList
        keys={["a", "b", "c"]}
        takesPointer
        announcesFirst={announcesFirst}
        controls={controls}
        noted={() => {}}
      />,
    );
    act(() => controls.moveOnItsOwn(2));
    expect(shown(container)).toBe("a");
  },
);
