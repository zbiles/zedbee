import { useEffect, useRef } from "react";
import type { DOMElement } from "ink";
import type { TerminalSize } from "./use-terminal-size.js";
import { revealOffsetForTarget } from "./viewport.js";

interface FocusPosition extends TerminalSize {
  readonly focus: number;
}

interface FocusRevealOptions extends FocusPosition {
  readonly offset: number;
  readonly setOffset: (offset: number) => void;
  /** False while another screen hides the focusable one. */
  readonly active?: boolean;
}

/** Keeps the focused target visible after focus or terminal size changes. */
export function useFocusReveal({
  columns,
  rows,
  focus,
  offset,
  setOffset,
  active = true,
}: FocusRevealOptions) {
  const activeTargetRef = useRef<DOMElement>(null);
  const contentRef = useRef<DOMElement>(null);
  const offsetRef = useRef(offset);
  const lastRevealRef = useRef<FocusPosition | undefined>(undefined);
  const pendingGeometryRef = useRef(false);
  offsetRef.current = offset;

  useEffect(() => {
    const previous = lastRevealRef.current;
    const geometryChanged =
      previous === undefined ||
      previous.columns !== columns ||
      previous.rows !== rows;
    if (!active) {
      pendingGeometryRef.current = geometryChanged;
      return;
    }
    const focusChanged = previous === undefined || previous.focus !== focus;
    const shouldReveal =
      focusChanged || geometryChanged || pendingGeometryRef.current;
    pendingGeometryRef.current = false;
    lastRevealRef.current = { columns, rows, focus };
    if (!shouldReveal) return;
    const currentOffset = offsetRef.current;
    const nextOffset = revealOffsetForTarget(
      activeTargetRef.current,
      contentRef.current,
      rows,
      currentOffset,
    );
    if (nextOffset !== undefined && nextOffset !== currentOffset) {
      setOffset(nextOffset);
    }
  }, [active, columns, focus, rows, setOffset]);
  return { activeTargetRef, contentRef };
}
