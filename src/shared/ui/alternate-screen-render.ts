import { LIMITS } from "../settings/limits.js";

export const CURSOR_HOME = "\u001b[H";

export function alternateScreenMaxFps(): number {
  return LIMITS.terminal.framesPerSecond;
}

export function alternateScreenRenderOptions() {
  let homeTemporaryScreen = true;
  return Object.freeze({
    exitOnCtrlC: false,
    patchConsole: false,
    maxFps: alternateScreenMaxFps(),
    alternateScreen: true,
    onRender() {
      if (!homeTemporaryScreen) return;
      homeTemporaryScreen = false;
      process.stdout.write(CURSOR_HOME);
    },
  });
}
