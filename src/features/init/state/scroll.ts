import { useState } from "react";
import { useFocusReveal } from "../../../shared/ui/use-focus-reveal.js";
import type { TerminalSize } from "../../../shared/ui/use-terminal-size.js";
import { useViewportScroll } from "../../../shared/ui/use-viewport-scroll.js";
import type { InitPhase } from "./review-state.js";

interface InitScrollPosition extends TerminalSize {
  readonly phase: InitPhase;
  readonly focus: number;
}

/** Each screen keeps its own scroll offset; setup also follows the focus. */
export function useInitScroll({
  phase,
  focus,
  columns,
  rows,
}: InitScrollPosition) {
  const [setupOffset, setSetupOffset] = useState(0);
  const [reviewOffset, setReviewOffset] = useState(0);
  const configuring = phase === "configure";
  const activeOffset = configuring ? setupOffset : reviewOffset;
  const setActiveOffset = configuring ? setSetupOffset : setReviewOffset;
  const scroll = useViewportScroll(rows, setActiveOffset);
  const refs = useFocusReveal({
    columns,
    rows,
    focus,
    offset: setupOffset,
    setOffset: setSetupOffset,
    active: configuring,
  });
  return { ...refs, ...scroll, activeOffset, setActiveOffset };
}
