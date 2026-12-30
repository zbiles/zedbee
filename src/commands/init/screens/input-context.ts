import type { InitSelection } from "../../../setup/selection-policy.js";
import type {
  EvaluatedExecutableImports,
  InitProposal,
} from "../../../setup/types.js";
import type { InitOperation } from "../operation.js";
import type { InitChoices, InitForm } from "./form.js";
import type { InitPhase } from "./review-state.js";

/** What one render of the prompt gives its key handlers. */
export interface InitInputContext {
  readonly proposal: InitProposal;
  readonly reviewedProposal: InitProposal;
  readonly proposalForSelection: (selection: InitSelection) => InitProposal;
  readonly evaluateExecutableImport:
    | ((signal: AbortSignal) => Promise<EvaluatedExecutableImports | undefined>)
    | undefined;
  readonly evaluation: InitOperation<EvaluatedExecutableImports | undefined>;
  readonly form: InitForm;
  readonly choices: InitChoices;
  readonly phase: InitPhase;
  readonly setPhase: (phase: InitPhase) => void;
  readonly preparingReview: boolean;
  readonly visibleHeight: number;
  readonly scrollBy: (delta: number) => void;
  readonly beginReview: () => void;
  /** Report the decision and close the prompt. */
  readonly decide: (decision: false | InitProposal) => void;
}
