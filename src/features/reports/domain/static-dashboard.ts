import { selectOutputFormat } from "../../../shared/command/output-format.js";

export function useStaticDashboard(
  format: "auto" | "text" | "json",
  {
    stdoutIsTTY,
    width,
    env,
  }: {
    stdoutIsTTY: boolean;
    width: number;
    env: Readonly<Record<string, string | undefined>>;
  },
): boolean {
  return (
    format === "auto" &&
    selectOutputFormat("auto", {
      stdoutIsTTY,
      width,
      env,
    }) === "ink"
  );
}

export async function deliverDashboard(
  render: () => Promise<void>,
  writeText: () => void,
): Promise<void> {
  try {
    await render();
  } catch {
    writeText();
  }
}
