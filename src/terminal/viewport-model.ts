export function clampScrollOffset(
  offset: number,
  contentHeight: number,
  viewportHeight: number,
): number {
  return Math.min(
    Math.max(0, Math.trunc(offset)),
    Math.max(
      0,
      Math.trunc(contentHeight) - Math.max(1, Math.trunc(viewportHeight)),
    ),
  );
}

export function pageScrollStep(viewportHeight: number): number {
  return Math.max(1, Math.trunc(viewportHeight) - 2);
}

export function minimalRevealOffset({
  offset,
  viewportHeight,
  targetTop,
  targetHeight,
  contentHeight,
}: {
  readonly offset: number;
  readonly viewportHeight: number;
  readonly targetTop: number;
  readonly targetHeight: number;
  readonly contentHeight: number;
}): number {
  const visibleHeight = Math.max(1, Math.trunc(viewportHeight));
  const current = clampScrollOffset(offset, contentHeight, visibleHeight);
  const top = Math.max(0, Math.trunc(targetTop));
  const height = Math.max(1, Math.trunc(targetHeight));
  if (top < current)
    return clampScrollOffset(top, contentHeight, visibleHeight);
  const targetBottom = top + height;
  if (targetBottom > current + visibleHeight) {
    return clampScrollOffset(
      height > visibleHeight ? top : targetBottom - visibleHeight,
      contentHeight,
      visibleHeight,
    );
  }
  return current;
}

export function revealOffsetForTarget(
  offset: number,
  terminalRows: number,
  target: Readonly<{ y: number; height: number }>,
  content: Readonly<{ y: number; height: number }>,
): number {
  if (target.height <= 0 || content.height <= 0) return offset;
  const terminalHeight = Math.max(1, Math.trunc(terminalRows));
  const visibleHeight =
    content.height > terminalHeight && terminalHeight >= 3
      ? terminalHeight - 2
      : terminalHeight;
  return minimalRevealOffset({
    offset,
    viewportHeight: visibleHeight,
    targetTop: target.y - content.y,
    targetHeight: target.height,
    contentHeight: content.height,
  });
}

const SGR_MOUSE = /(?:\u001b)?\[<(\d+);\d+;\d+[Mm]/gu;

const SGR_MOUSE_REPORT = /(?:\u001b)?\[<\d+;\d+;\d+[Mm]/u;

export function isSgrMouseReport(input: string): boolean {
  return SGR_MOUSE_REPORT.test(input);
}

export function parseSgrWheelDelta(input: string): number {
  let delta = 0;
  for (const match of input.matchAll(SGR_MOUSE)) {
    const code = Number(match[1]);
    if (code === 64) delta -= 3;
    if (code === 65) delta += 3;
  }
  return delta;
}
