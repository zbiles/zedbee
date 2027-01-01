import { SOURCE_PLACEHOLDER } from "../../../core/findings/diagnostic-redaction.js";
import { escapeRegExp } from "../../../shared/escape-regexp.js";

const NAME = String.raw`[\w$]+(?:\??\.[\w$]+)*`;

/** The openings of the messages whose every other word belongs to the plugin. */
const ABOUT_A_HOOK = new RegExp(
  `^React Hook (?:"(${NAME})"|(${NAME})) (?:is|has|was|may|cannot|requires|received|does) `,
  "u",
);
const ABOUT_A_DEPENDENCY = new RegExp(
  `^The '${NAME}' [a-z ]+ the dependencies of (?:"(${NAME})"|(${NAME})) Hook `,
  "u",
);

const QUOTED_NAME = new RegExp(
  String.raw`(?<=[\s(])(?!"use")(['"])${NAME}(?:\([\w$]+ => \.\.\.\))?\1`,
  "gu",
);
const OTHER_QUOTED = /(?<=[\s(])['"`](?!use")|[[\]{}`\\]/u;

/**
 * Turns a message of the React Hooks plugin into its sentence without names.
 * The plugin writes whole sentences instead of supplying templates. Gives
 * undefined for a message that may hold other source, such as a literal.
 */
export function hooksMessageTemplate(message: string): string | undefined {
  const opening =
    ABOUT_A_HOOK.exec(message) ?? ABOUT_A_DEPENDENCY.exec(message);
  const hook = opening?.[1] ?? opening?.[2];
  if (hook === undefined) return undefined;
  const unquoted = message.replace(
    QUOTED_NAME,
    (_name, quote: string) => `${quote}\0${quote}`,
  );
  const sentence = unquoted.replace(
    new RegExp(`(?<![\\w$.])${escapeRegExp(hook)}(?![\\w$])`, "gu"),
    "\0",
  );
  if (OTHER_QUOTED.test(sentence.replace(/(['"])\0\1/gu, ""))) return undefined;
  return sentence.replaceAll("\0", SOURCE_PLACEHOLDER);
}
