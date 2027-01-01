import { defined } from "../../../shared/defined.js";
import { sha256Hex } from "../../../shared/sha256.js";

/** Where a message points to, such as the other declaration of a name. */
const OTHER_LINE = / on line \d+(?: column \d+)?/gu;
/** What a rule with a limit counted, such as `(12). Maximum allowed is 8`. */
const COUNTED = /\b\d+(?=\)?\. Maximum allowed is \d)/u;

interface ComparedMessage {
  readonly comparisonIdentity: string;
  readonly amount?: number;
}

/**
 * What tells a lint problem apart from others at the same place. Lines it
 * mentions move with every edit, so they are left out. What it counted is kept
 * apart, so an old problem can shrink without becoming a new one.
 */
export function comparedMessage(message: string, prefix = ""): ComparedMessage {
  const counted = COUNTED.exec(message)?.[0];
  return {
    comparisonIdentity: sha256Hex(
      prefix + message.replaceAll(OTHER_LINE, "").replace(COUNTED, "#"),
    ),
    ...defined({ amount: counted === undefined ? undefined : Number(counted) }),
  };
}
