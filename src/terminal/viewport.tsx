import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import { Box, Text, measureElement, useBoxMetrics, type DOMElement } from "ink";
import {
  clampScrollOffset,
  revealOffsetForTarget as revealOffsetForBounds,
} from "./viewport-model.js";
import { colorProp, ZEDBEE_THEME } from "./theme.js";

export interface TerminalViewportMetrics {
  readonly contentHeight: number;
  readonly visibleHeight: number;
}

export interface TerminalViewportProps {
  readonly width: number;
  readonly height: number;
  readonly offset: number;
  readonly color: boolean;
  readonly children: ReactNode;
  readonly contentRef?: RefObject<DOMElement | null>;
  onOffsetChange(offset: number): void;
  onMetricsChange?(metrics: TerminalViewportMetrics): void;
}

export function revealOffsetForTarget(
  target: DOMElement | null,
  content: DOMElement | null,
  rows: number,
  currentOffset: number,
): number | undefined {
  if (target === null || content === null) return undefined;
  const targetBounds = measureElement(target);
  const contentBounds = measureElement(content);
  if (targetBounds.height <= 0 || contentBounds.height <= 0) return undefined;
  return revealOffsetForBounds(
    currentOffset,
    rows,
    targetBounds,
    contentBounds,
  );
}

interface IndicatorRowProps {
  readonly width: number;
  readonly color: boolean;
  readonly children?: ReactNode;
}

interface ViewportGeometry extends TerminalViewportMetrics {
  readonly hasMeasured: boolean;
  readonly showIndicators: boolean;
  readonly clampedOffset: number;
}

interface ClampRequest extends TerminalViewportMetrics {
  readonly offset: number;
  readonly requestedOffset: number;
}

function IndicatorRow({ width, color, children }: IndicatorRowProps) {
  return (
    <Box
      width={width}
      height={1}
      minHeight={1}
      flexShrink={0}
      justifyContent="center"
    >
      {children === undefined ? null : (
        <Text dimColor={color} {...colorProp(color, ZEDBEE_THEME.yellow)}>
          {children}
        </Text>
      )}
    </Box>
  );
}

/** Asks once per offset and size for an offset the content allows. */
function useClampedOffset(
  {
    hasMeasured,
    clampedOffset,
    contentHeight,
    visibleHeight,
  }: ViewportGeometry,
  offset: number,
  onOffsetChange: (offset: number) => void,
): void {
  const previousClampRequest = useRef<ClampRequest | undefined>(undefined);
  useEffect(() => {
    if (!hasMeasured) return;
    if (clampedOffset === offset) {
      previousClampRequest.current = undefined;
      return;
    }
    const previous = previousClampRequest.current;
    if (
      previous?.offset === offset &&
      previous.contentHeight === contentHeight &&
      previous.visibleHeight === visibleHeight &&
      previous.requestedOffset === clampedOffset
    ) {
      return;
    }
    previousClampRequest.current = {
      offset,
      contentHeight,
      visibleHeight,
      requestedOffset: clampedOffset,
    };
    onOffsetChange(clampedOffset);
  }, [
    clampedOffset,
    contentHeight,
    hasMeasured,
    offset,
    onOffsetChange,
    visibleHeight,
  ]);
}

function useMetricsReport(
  { hasMeasured, contentHeight, visibleHeight }: ViewportGeometry,
  onMetricsChange: TerminalViewportProps["onMetricsChange"],
): void {
  const previousMetrics = useRef<TerminalViewportMetrics | undefined>(
    undefined,
  );
  useEffect(() => {
    if (!hasMeasured || onMetricsChange === undefined) return;
    const previous = previousMetrics.current;
    if (
      previous?.contentHeight === contentHeight &&
      previous.visibleHeight === visibleHeight
    ) {
      return;
    }
    const metrics = { contentHeight, visibleHeight };
    previousMetrics.current = metrics;
    onMetricsChange(metrics);
  }, [contentHeight, hasMeasured, onMetricsChange, visibleHeight]);
}

/** Fits the measured content to the terminal, leaving room for indicators. */
function useViewportGeometry(
  contentRef: RefObject<DOMElement | null>,
  terminalHeight: number,
  offset: number,
): ViewportGeometry {
  const { height: contentHeight, hasMeasured } = useBoxMetrics(contentRef);
  const overflows = hasMeasured && contentHeight > terminalHeight;
  const showIndicators = overflows && terminalHeight >= 3;
  const visibleHeight = showIndicators
    ? Math.max(1, terminalHeight - 2)
    : terminalHeight;
  return {
    hasMeasured,
    contentHeight,
    visibleHeight,
    showIndicators,
    clampedOffset: clampScrollOffset(offset, contentHeight, visibleHeight),
  };
}

/** The visible rows, between lines that say whether there is more to see. */
function IndicatedContent({
  width,
  height,
  geometry: { clampedOffset, visibleHeight, contentHeight },
  color,
  children,
}: {
  readonly width: number;
  readonly height: number;
  readonly geometry: ViewportGeometry;
  readonly color: boolean;
  readonly children: ReactNode;
}) {
  const hasMoreAbove = clampedOffset > 0;
  const hasMoreBelow = clampedOffset + visibleHeight < contentHeight;
  const aboveIndicator = width >= 12 ? "↑ MORE ABOVE" : "↑";
  const belowIndicator = width >= 12 ? "↓ MORE BELOW" : "↓";
  return (
    <Box
      width={width}
      height={height}
      flexDirection="column"
      overflowX="hidden"
    >
      <IndicatorRow width={width} color={color}>
        {hasMoreAbove ? aboveIndicator : undefined}
      </IndicatorRow>
      <Box
        width={width}
        height={visibleHeight}
        flexShrink={0}
        overflowX="hidden"
        overflowY="hidden"
      >
        {children}
      </Box>
      <IndicatorRow width={width} color={color}>
        {hasMoreBelow ? belowIndicator : undefined}
      </IndicatorRow>
    </Box>
  );
}

export function TerminalViewport({
  width,
  height,
  offset,
  color,
  children,
  contentRef,
  onOffsetChange,
  onMetricsChange,
}: TerminalViewportProps) {
  const fallbackContentRef = useRef<DOMElement>(null);
  const measuredContentRef = contentRef ?? fallbackContentRef;
  const terminalWidth = Math.max(1, Math.trunc(width));
  const terminalHeight = Math.max(1, Math.trunc(height));
  const geometry = useViewportGeometry(
    measuredContentRef,
    terminalHeight,
    offset,
  );
  useClampedOffset(geometry, offset, onOffsetChange);
  useMetricsReport(geometry, onMetricsChange);

  const content = (
    <Box
      ref={measuredContentRef}
      position="absolute"
      width={terminalWidth}
      flexDirection="column"
      flexShrink={0}
      marginTop={-geometry.clampedOffset}
    >
      {children}
    </Box>
  );
  if (geometry.showIndicators) {
    return (
      <IndicatedContent
        width={terminalWidth}
        height={terminalHeight}
        geometry={geometry}
        color={color}
      >
        {content}
      </IndicatedContent>
    );
  }
  return (
    <Box
      width={terminalWidth}
      height={terminalHeight}
      flexDirection="column"
      overflowX="hidden"
      overflowY="hidden"
    >
      {content}
    </Box>
  );
}
