import { useState, type Dispatch, type SetStateAction } from "react";
import { clampScrollOffset } from "./viewport-model.js";
import type { TerminalViewportMetrics } from "./viewport.js";

/** Scrolls an offset within the content height the viewport last measured. */
export function useViewportScroll(
  rows: number,
  setOffset: Dispatch<SetStateAction<number>>,
) {
  const [viewportMetrics, setViewportMetrics] =
    useState<TerminalViewportMetrics>({
      contentHeight: 0,
      visibleHeight: rows,
    });
  const scrollBy = (delta: number): void => {
    setOffset((current) =>
      clampScrollOffset(
        current + delta,
        viewportMetrics.contentHeight,
        viewportMetrics.visibleHeight,
      ),
    );
  };
  return { viewportMetrics, setViewportMetrics, scrollBy };
}
