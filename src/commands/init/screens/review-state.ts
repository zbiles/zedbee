import { useEffect, useRef, useState } from "react";
import type {
  EvaluatedExecutableImports,
  InitProposal,
} from "../../../setup/types.js";
import { InitOperation, type InitOperationState } from "../operation.js";

export type InitPhase = "configure" | "review";

/** Which screen is showing, and the optional async step before review. */
export function useInitReview(
  prepareReview:
    ((proposal: InitProposal) => Promise<InitProposal>) | undefined,
) {
  const [phase, setPhase] = useState<InitPhase>("configure");
  const [preparedReview, setPreparedReview] = useState<InitProposal>();
  const [preparingReview, setPreparingReview] = useState(false);
  const [reviewError, setReviewError] = useState<string>();
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );
  const openReview = (selectedProposal: InitProposal) => {
    if (prepareReview === undefined) {
      setPhase("review");
      return;
    }
    setPreparingReview(true);
    setReviewError(undefined);
    void prepareReview(selectedProposal)
      .then((value) => {
        if (mounted.current) {
          setPreparedReview(value);
          setPhase("review");
        }
      })
      .catch((cause: unknown) => {
        if (mounted.current)
          setReviewError(
            cause instanceof Error
              ? cause.message
              : "Could not prepare setup review.",
          );
      })
      .finally(() => {
        if (mounted.current) setPreparingReview(false);
      });
  };
  return {
    phase,
    setPhase,
    preparedReview,
    preparingReview,
    reviewError,
    openReview,
  };
}

/** Owns the consented evaluation of executable formatter settings. */
export function useExecutableEvaluation() {
  const [evaluationState, setEvaluationState] = useState<InitOperationState>({
    status: "idle",
  });
  const [evaluation] = useState(
    () =>
      new InitOperation<EvaluatedExecutableImports | undefined>(
        setEvaluationState,
      ),
  );
  useEffect(() => () => evaluation.dispose(), [evaluation]);
  return { evaluationState, evaluation };
}
