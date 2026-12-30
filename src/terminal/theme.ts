export const ZEDBEE_THEME = {
  primary: "#e7e9ef",
  secondary: "#9298a5",
  muted: "#656c78",
  border: "#484e59",
  divider: "#32363e",
  wordmark: "#f3f4f6",
  yellow: "#fecd23",
  pass: "#55cf82",
  warning: "#e8b84c",
  failure: "#ef6559",
  wing: "#f3f4f6",
  beeBlack: "#2e2e2e",
  surface: "#000000",
} as const;

export type ThemeTone = keyof typeof ZEDBEE_THEME;

export function colorProp(enabled: boolean, color: string): { color?: string } {
  return enabled ? { color } : {};
}
