import { Box, Text } from "ink";
import { projectEslintNotices } from "../../../reports/sections/project-eslint-notices.js";
import { pythonCoverageNotices } from "../../../reports/sections/python-coverage.js";
import type { ScanReport } from "../../../scan/report.js";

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
