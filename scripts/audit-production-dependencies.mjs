import { auditProductionDependencies } from "./licensing/production-audit.mjs";

process.exitCode = auditProductionDependencies(
  process.cwd(),
  process.argv.slice(2),
);
