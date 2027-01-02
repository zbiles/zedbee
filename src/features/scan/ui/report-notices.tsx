import { Box, Text } from "ink";
import type { ScanReport } from "#src/features/reports/index.js";
import { projectEslintNotices } from "../domain/report/sections/project-eslint-notices.js";
import { pythonCoverageNotices } from "../domain/report/sections/python-coverage.js";

/** Notices about how checks ran, shown above every other result. */
export function ReportNotices({ report }: { readonly report: ScanReport }) {
  return [
    ...projectEslintNotices(report),
    ...pythonCoverageNotices(report),
  ].map((notice) => (
    <Box key={notice} marginY={1}>
      <Text>{notice}</Text>
    </Box>
  ));
}
