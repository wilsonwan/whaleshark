import { memo, useEffect, useRef } from "react";

export const Formula = memo(function Formula({
  value,
  display,
}: {
  value: string;
  display: boolean;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const element = ref.current!;
    element.textContent = value;
    let active = true;
    void import("./typeset")
      .then(({ typeset }) => {
        if (active) typeset(element, value, display);
      })
      .catch(() => {
        if (active) element.textContent = value;
      });
    return () => {
      active = false;
    };
  }, [value, display]);
  return (
    <span
      ref={ref}
      data-reading-length={value.length}
      className={
        display
          ? "block max-w-full overflow-x-auto overflow-y-hidden overscroll-contain -my-1 py-1 whitespace-pre-wrap [&_.katex-display]:m-0! [&_.katex-display]:w-max [&_.katex-display]:min-w-full"
          : "inline-block max-w-full overflow-x-auto overflow-y-hidden overscroll-contain -my-1 py-1 align-middle whitespace-nowrap [&_.katex]:whitespace-nowrap"
      }
    />
  );
});
