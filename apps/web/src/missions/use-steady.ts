import { useRef, useSyncExternalStore } from "react";

const sameFields = <T extends object>(a: T, b: T) =>
  (Object.keys(b) as (keyof T)[]).every((key) => Object.is(a[key], b[key]));

/** What `read` finds, as the same object until one of its fields is another. */
export function useSteady<T extends object>(
  subscribe: (listener: () => void) => () => void,
  read: () => T,
): T {
  const last = useRef<T | null>(null);
  const steady = () => {
    const next = read();
    if (!last.current || !sameFields(last.current, next)) last.current = next;
    return last.current;
  };
  return useSyncExternalStore(subscribe, steady, steady);
}
