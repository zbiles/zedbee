import { isAbsolute, parse } from "node:path";
import type { EnvironmentVariables } from "../../shared/settings/environment.js";

/**
 * Where processes that outlive a command start. Reinstalling Swarm replaces its
 * own folder, and a process whose folder is gone cannot even ask where it is.
 */
const LASTING_DIRECTORY = parse(process.execPath).root;

const PRELOAD_FLAG =
  /^(?:-r|--require|--import|--loader|--experimental-loader)(?:=(.*))?$/su;
const URL_SPECIFIER = /^(?:file|data|node):/u;

/** One option as written, where double quotes may surround spaces. */
const NODE_OPTION = /(?:"(?:\\.|[^"\\])*"|[^\s"])+/gu;

/** Node reads a backslash as an escape only inside quotes. */
function unquoted(option: string): string {
  return option.replaceAll(/"((?:\\.|[^"\\])*)"/gsu, (_quoted, text: string) =>
    text.replaceAll(/\\(.)/gsu, "$1"),
  );
}

/**
 * Leaves out modules that Node would look for from the current folder, such as
 * `-r dotenv/config`. Started elsewhere, Node cannot find them and exits.
 */
export function withoutRelativePreloads(nodeOptions: string): string {
  const options = nodeOptions.match(NODE_OPTION) ?? [];
  const kept: string[] = [];
  for (let at = 0; at < options.length; at++) {
    const option = options[at]!;
    const flag = PRELOAD_FLAG.exec(unquoted(option));
    if (flag === null) {
      kept.push(option);
      continue;
    }
    const written =
      flag[1] === undefined ? options.slice(at, ++at + 1) : [option];
    const module = flag[1] ?? unquoted(written[1] ?? "");
    if (isAbsolute(module) || URL_SPECIFIER.test(module)) kept.push(...written);
  }
  return kept.join(" ");
}

/** How to start a process that outlives a command: where, and with what. */
export function lastingProcessOptions(env: EnvironmentVariables): {
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
} {
  const { NODE_OPTIONS } = env;
  return {
    cwd: LASTING_DIRECTORY,
    env:
      NODE_OPTIONS === undefined
        ? { ...env }
        : { ...env, NODE_OPTIONS: withoutRelativePreloads(NODE_OPTIONS) },
  };
}
