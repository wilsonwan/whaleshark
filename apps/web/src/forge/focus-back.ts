import { useLayoutEffect, useRef } from "react";

const itemTitle = () => document.querySelector<HTMLElement>('[data-forge] h2[tabindex="-1"]');

/**
 * Gives the keyboard back to what opened a form, once the form is gone and nothing else has it.
 * It goes to the item's title when the item was read again and the opener went with it.
 */
export function useFocusBack(form: string | undefined, disabled: boolean) {
  const opener = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (form || disabled || !opener.current) return;
    const target = opener.current.isConnected ? opener.current : itemTitle();
    opener.current = null;
    if (document.activeElement === document.body) target?.focus({ preventScroll: true });
  }, [form, disabled]);
  return () => {
    opener.current = document.activeElement as HTMLElement;
  };
}
