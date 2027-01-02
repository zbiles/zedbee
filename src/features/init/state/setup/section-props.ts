import type { RefObject } from "react";
import type { DOMElement } from "ink";
import type { InitProposal } from "#src/features/init/contract/types.js";

/** What every section of the setup panel needs to draw its rows. */
export interface SetupSectionProps {
  /** The proposal for the current choices. */
  readonly proposal: InitProposal;
  /** The index of the focused row, counted as in `focus.ts`. */
  readonly focus: number;
  /** Attached to the focused row so the viewport can keep it visible. */
  readonly activeTargetRef: RefObject<DOMElement | null>;
  readonly color: boolean;
}
