import { useInput } from "ink";
import {
  isCancellationInput,
  viewportScrollDelta,
} from "../../../shared/ui/prompt-input.js";
import { useViewportScroll } from "../../../shared/ui/use-viewport-scroll.js";

/** Scrolls the plan, moves between the buttons and activates one. */
export function useFixKeys({
  scroll: { viewportMetrics, scrollBy },
  toggleFocus,
  activate,
  cancel,
}: {
  readonly scroll: ReturnType<typeof useViewportScroll>;
  readonly toggleFocus: () => void;
  readonly activate: () => void;
  readonly cancel: () => void;
}): void {
  const { contentHeight, visibleHeight } = viewportMetrics;
  useInput((input, key) => {
    const scrollDelta = viewportScrollDelta(input, key, visibleHeight);
    if (scrollDelta !== undefined) {
      if (scrollDelta !== 0) scrollBy(scrollDelta);
    } else if (isCancellationInput(input, key)) {
      cancel();
    } else if (key.tab || key.leftArrow || key.rightArrow) {
      toggleFocus();
    } else if (key.upArrow || key.downArrow) {
      if (contentHeight > visibleHeight) scrollBy(key.downArrow ? 1 : -1);
      else toggleFocus();
    } else if (key.return || input === " ") {
      activate();
    }
  });
}
