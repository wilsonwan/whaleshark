import { createContext, useContext, useLayoutEffect } from "react";
import { viewVisit } from "../history/history";

export type ReviewWork = { visit: number; key: string };
export const ReviewBinding = createContext<((work: ReviewWork) => void) | null>(null);

export function useReviewGuard(key: string) {
  const bind = useContext(ReviewBinding);
  useLayoutEffect(() => {
    bind?.({ visit: viewVisit(), key });
  }, [bind, key]);
}
