import { LIMITS } from "../../settings/limits.js";
import { childEnvironment } from "../../settings/child-environment.js";
import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import type { LRParser } from "@lezer/lr";
import { CheckIncompleteError } from "../results/incomplete-error.js";
import { scorePythonReadability, type PythonMetric } from "./readability.js";

export type PythonCheck =
  "lint" | "security" | "complexity" | "readability" | "formatting";
export interface PythonFilePolicy {
  readonly checks?: readonly PythonCheck[];
  readonly lintRules?: readonly string[];
  readonly securityRules?: readonly string[];
  readonly complexityThreshold?: number;
  readonly readabilityThreshold?: number;
}
export interface PythonSnapshotFile {
  readonly path: string;
  readonly text: string;
  readonly policy?: PythonFilePolicy;
}
export interface PythonSnapshotOptions {
  readonly executable: string;
  readonly parserPath?: string;
  readonly files: readonly PythonSnapshotFile[];
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}
export interface PythonDiagnostic {
  readonly check: Exclude<PythonCheck, "formatting">;
  readonly ruleId: string;
  readonly message: string;
  readonly line: number;
  readonly endLine: number;
  readonly column: number;
  readonly endColumn: number;
  readonly metric?: number;
  readonly entity?: {
    readonly name: string;
    readonly identity: string;
    readonly startLine: number;
    readonly endLine: number;
  };
}
export interface PythonFileResult {
  readonly path: string;
  readonly diagnostics: PythonDiagnostic[];
  formattedText?: string;
  incompleteChecks?: PythonCheck[];
}
export interface PythonSnapshotResult {
  readonly files: PythonFileResult[];
}
const defaultChecks: readonly PythonCheck[] = [
  "lint",
  "security",
  "complexity",
  "readability",
  "formatting",
];
const lintDefaults = ["E4", "E7", "E9", "F"];
const securityDefaults = ["S102", "S307", "S501", "S506"];
const messages: Record<string, string> = {
  F401: "An imported name is unused.",
  F821: "A name is undefined.",
  F841: "A local variable is assigned but never used.",
  E402: "An import appears after other statements.",
  E722: "A bare except catches all exceptions.",
  E999: "Python syntax is invalid.",
  "invalid-syntax": "Python syntax is invalid.",
  S102: "Dynamic execution can run untrusted code.",
  S307: "Dynamic evaluation can run untrusted code.",
  S501: "TLS certificate verification is disabled.",
  S506: "Unsafe YAML loading can execute code.",
};
function incomplete(): CheckIncompleteError {
  return new CheckIncompleteError({
    code: "PYTHON_ANALYSIS_INCOMPLETE",
    message: "Python analysis could not be completed.",
    remediation:
      "Run zedbee python install to repair the Python runtime, then scan again.",
  });
}
function run(
  executable: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
  signal?: AbortSignal,
  input?: string,
): Promise<{ code: number; out: string }> {
  return new Promise((resolveRun, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Python analysis aborted", "AbortError"));
      return;
    }
    const child = spawn(executable, args, {
      cwd,
      stdio: ["pipe", "pipe", "pipe"],
      env: childEnvironment({ home: cwd }),
    });
    let output = "",
      size = 0,
      done = false;
    let pendingError: unknown;
    const decoder = new StringDecoder("utf8");
    const finish = (error?: unknown, code?: number) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      if (error) reject(error);
      else resolveRun({ code: code!, out: output + decoder.end() });
    };
    const stop = (error: unknown) => {
      if (pendingError !== undefined) return;
      pendingError = error;
      child.kill("SIGKILL");
    };
    const abort = () =>
      stop(new DOMException("Python analysis aborted", "AbortError"));
    const timer = setTimeout(() => {
      stop(incomplete());
    }, timeoutMs);
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    child.on("error", () => {
      pendingError ??= incomplete();
    });
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > LIMITS.python.outputBytes) {
        stop(incomplete());
      } else output += decoder.write(chunk);
    });
    child.stderr.on("data", () => {});
    child.on("close", (code) =>
      finish(
        pendingError ?? (code === null ? incomplete() : undefined),
        code ?? undefined,
      ),
    );
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}
export async function analyzePythonSnapshot(
  options: PythonSnapshotOptions,
): Promise<PythonSnapshotResult> {
  if (
    !isAbsolute(options.executable) ||
    !Number.isFinite(options.timeoutMs ?? LIMITS.python.runMs) ||
    (options.timeoutMs ?? LIMITS.python.runMs) <= 0
  )
    throw incomplete();
  if (options.files.length > 1000) throw incomplete();
  const seen = new Set<string>();
  for (const file of options.files) {
    if (
      Buffer.byteLength(file.text, "utf8") > LIMITS.python.fileBytes ||
      Buffer.byteLength(file.path, "utf8") > 512 ||
      !file.path ||
      file.path.includes("\\") ||
      isAbsolute(file.path) ||
      file.path.split("/").some((p) => !p || p === "." || p === "..") ||
      !/\.pyi?$/u.test(file.path) ||
      seen.has(file.path)
    )
      throw new Error("Invalid Python snapshot path.");
    seen.add(file.path);
  }
  const root = await realpath(await mkdtemp(join(tmpdir(), "zedbee-python-")));
  try {
    const results: PythonFileResult[] = options.files.map((f) => ({
      path: f.path,
      diagnostics: [],
    }));
    const byPath = new Map(results.map((r) => [r.path, r]));
    const groups = new Map<string, PythonSnapshotFile[]>();
    let parser: LRParser | undefined;
    const needsParser = options.files.some((f) =>
      (f.policy?.checks ?? defaultChecks).some(
        (c) => c === "readability" || c === "complexity",
      ),
    );
    if (needsParser) {
      if (
        !options.parserPath ||
        (!isAbsolute(options.parserPath) &&
          !options.parserPath.startsWith("data:text/javascript;base64,"))
      )
        throw incomplete();
      try {
        parser = (
          (await import(
            options.parserPath.startsWith("data:")
              ? options.parserPath
              : pathToFileURL(options.parserPath).href
          )) as { parser: LRParser }
        ).parser;
        if (!parser || typeof parser.parse !== "function") throw incomplete();
      } catch {
        throw incomplete();
      }
    }
    for (const file of options.files) {
      const full = resolve(root, ...file.path.split("/"));
      if (!full.startsWith(root + sep)) throw incomplete();
      await mkdir(dirname(full), { recursive: true });
      await writeFile(full, file.text, { mode: 0o600 });
      const checks = file.policy?.checks ?? defaultChecks;
      const rules = [
        ...(checks.includes("lint")
          ? (file.policy?.lintRules ?? lintDefaults)
          : []),
        ...(checks.includes("security")
          ? (file.policy?.securityRules ?? securityDefaults)
          : []),
        ...(checks.includes("complexity") ? ["C901"] : []),
      ];
      if (rules.some((r) => !/^[A-Z][A-Z0-9]*$/u.test(r))) throw incomplete();
      if (rules.length) {
        const key = [...new Set(rules)].sort().join(",");
        const group = groups.get(key);
        if (group) group.push(file);
        else groups.set(key, [file]);
      }
      if (checks.includes("readability") || checks.includes("complexity")) {
        let metrics: PythonMetric[];
        try {
          metrics = await scorePythonReadability(file.text, parser!);
        } catch {
          byPath.get(file.path)!.incompleteChecks = checks.filter(
            (c) => c === "readability" || c === "complexity",
          );
          metrics = [];
        }
        for (const metric of metrics) {
          const entity = {
            name: metric.name,
            identity: metric.identity,
            startLine: metric.startLine,
            endLine: metric.endLine,
          };
          if (checks.includes("readability"))
            byPath.get(file.path)!.diagnostics.push({
              check: "readability",
              ruleId: "readability-complexity",
              message: "Readability complexity metric.",
              line: metric.startLine,
              endLine: metric.endLine,
              column: 1,
              endColumn: 1,
              metric: metric.score,
              entity,
            });
          if (checks.includes("complexity") && metric.name !== "<lambda>")
            byPath.get(file.path)!.diagnostics.push({
              check: "complexity",
              ruleId: "C901",
              message: "Cyclomatic complexity metric.",
              line: metric.definitionLine,
              endLine: metric.endLine,
              column: metric.definitionColumn,
              endColumn: metric.definitionColumn,
              metric: 1,
              entity,
            });
        }
      }
    }
    for (const [rules, group] of groups)
      for (let offset = 0; offset < group.length;) {
        // Windows has a 32,767 UTF-16 code unit command-line limit. Allow
        // ample room for quoting/escaping, the executable and fixed options.
        let budget = 24000 - 2 * (rules.length + options.executable.length);
        if (budget <= 0) throw incomplete();
        const files: PythonSnapshotFile[] = [];
        while (offset < group.length && files.length < 100) {
          const file = group[offset]!;
          const cost = 2 * file.path.length + 4;
          if (cost > budget && files.length) break;
          if (cost > budget) throw incomplete();
          files.push(file);
          budget -= cost;
          offset++;
        }
        const groupedPaths = new Set(files.map((f) => f.path));
        const out = await run(
          options.executable,
          [
            "check",
            "--isolated",
            "--no-cache",
            "--output-format",
            "json",
            "--ignore-noqa",
            "--config",
            "lint.mccabe.max-complexity=0",
            "--select",
            rules,
            "--",
            ...files.map((f) => f.path),
          ],
          root,
          options.timeoutMs ?? LIMITS.python.runMs,
          options.signal,
        );
        if (out.code !== 0 && out.code !== 1) throw incomplete();
        let data: unknown;
        try {
          data = JSON.parse(out.out);
        } catch {
          throw incomplete();
        }
        if (!Array.isArray(data)) throw incomplete();
        for (const item of data) {
          if (!item || typeof item !== "object") throw incomplete();
          const d = item as {
            filename?: unknown;
            code?: unknown;
            message?: unknown;
            location?: { row?: unknown; column?: unknown };
            end_location?: { row?: unknown; column?: unknown };
          };
          if (
            typeof d.filename !== "string" ||
            typeof d.code !== "string" ||
            !(
              /^[A-Z][A-Z0-9]*$/u.test(d.code) || d.code === "invalid-syntax"
            ) ||
            typeof d.location?.row !== "number" ||
            typeof d.location.column !== "number" ||
            typeof d.end_location?.row !== "number" ||
            typeof d.end_location.column !== "number"
          )
            throw incomplete();
          const path = d.filename.startsWith(root + sep)
            ? d.filename
                .slice(root.length + 1)
                .split(sep)
                .join("/")
            : d.filename.split(sep).join("/");
          const result = byPath.get(path);
          if (!result || !groupedPaths.has(path)) throw incomplete();
          const file = files.find((f) => f.path === path)!;
          const checks = file.policy?.checks ?? defaultChecks;
          if (d.code === "invalid-syntax" && checks.includes("security")) {
            const incompleteChecks = (result.incompleteChecks ??= []);
            if (!incompleteChecks.includes("security"))
              incompleteChecks.push("security");
          }
          if (d.code === "C901") {
            if (result.incompleteChecks?.includes("complexity")) continue;
            if (typeof d.message !== "string") throw incomplete();
            const match = /\((\d+) > \d+\)$/u.exec(d.message);
            if (!match) throw incomplete();
            const candidates = result.diagnostics.filter(
              (x) =>
                x.check === "complexity" &&
                x.entity &&
                x.line === d.location!.row &&
                x.column === d.location!.column,
            );
            candidates.sort(
              (a, b) => b.entity!.startLine - a.entity!.startLine,
            );
            const target = candidates[0];
            if (!target) throw incomplete();
            (target as { metric: number }).metric = Number(match[1]);
            continue;
          }
          const check = d.code.startsWith("S") ? "security" : "lint";
          if (!checks.includes(check)) continue;
          result.diagnostics.push({
            check,
            ruleId: d.code,
            message:
              messages[d.code] ??
              (check === "security"
                ? "Python structural security rule reported a finding."
                : "Python lint rule reported a finding."),
            line: d.location.row,
            endLine: d.end_location.row,
            column: d.location.column,
            endColumn: d.end_location.column,
          });
        }
      }
    for (const file of options.files)
      if ((file.policy?.checks ?? defaultChecks).includes("formatting")) {
        const out = await run(
          options.executable,
          [
            "format",
            "--isolated",
            "--no-cache",
            "--stdin-filename",
            file.path,
            "-",
          ],
          root,
          options.timeoutMs ?? LIMITS.python.runMs,
          options.signal,
          file.text,
        );
        if (out.code !== 0) {
          const result = byPath.get(file.path)!;
          (result.incompleteChecks ??= []).push("formatting");
        } else byPath.get(file.path)!.formattedText = out.out;
      }
    return { files: results };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
