import { useWindowSize } from "ink";

export interface TerminalSize {
  readonly columns: number;
  readonly rows: number;
}

/** The fixed size when one is given, else the live size, else the fallback. */
export function useTerminalSize(
  fallback: TerminalSize,
  fixed?: TerminalSize,
): TerminalSize {
  const live = useWindowSize();
  return {
    columns: fixed?.columns ?? live.columns ?? fallback.columns,
    rows: fixed?.rows ?? live.rows ?? fallback.rows,
  };
}
