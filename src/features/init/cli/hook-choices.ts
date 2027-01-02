import {
  detectHookIntegration,
  wouldStopHooksElsewhere,
  type DetectedHookIntegration,
  type InitHookChoice,
} from "#src/features/hooks/index.js";

interface HookChoiceRequest {
  readonly repositoryRoot: string;
  /** The hook the invocation asked for. */
  readonly requested: InitHookChoice;
  /** The integration that request resolved to. */
  readonly detected: DetectedHookIntegration;
  readonly hookCommand: string | undefined;
}

/** The hook setups the prompt offers, and the one it starts on. */
interface InteractiveHookChoices {
  readonly integrations: Map<InitHookChoice, DetectedHookIntegration>;
  selection: InitHookChoice;
  choices: readonly InitHookChoice[];
  readonly limitations: string[];
}

/** Offers tracked and repository-only setup beside a local hook. */
async function offerSharedHooks(
  request: HookChoiceRequest,
  offered: InteractiveHookChoices,
): Promise<void> {
  const { repositoryRoot, hookCommand } = request;
  try {
    offered.integrations.set(
      "tracked",
      await detectHookIntegration(repositoryRoot, "tracked", hookCommand),
    );
    // The preselected answer must not turn off hooks in another checkout.
    if (!(await wouldStopHooksElsewhere(repositoryRoot)))
      offered.selection = "tracked";
    offered.choices = ["none", "tracked", "raw"];
    try {
      offered.integrations.set(
        "repository",
        await detectHookIntegration(repositoryRoot, "repository", hookCommand),
      );
      offered.choices = ["none", "tracked", "repository", "raw"];
    } catch {
      offered.limitations.push(
        "Repository-only setup is unavailable because the existing hook runtime must be preserved. Choose tracked setup or the local hook.",
      );
    }
  } catch {
    offered.limitations.push(
      "Tracked setup is unavailable: it needs a root package.json and hook files that can be safely preserved. Local or No remains available.",
    );
  }
}

/** Offers tracked and repository-only setup beside an existing Husky hook. */
async function offerHuskyHooks(
  request: HookChoiceRequest,
  offered: InteractiveHookChoices,
): Promise<void> {
  const { repositoryRoot, requested, detected, hookCommand } = request;
  try {
    const tracked = await detectHookIntegration(
      repositoryRoot,
      "tracked",
      hookCommand,
    );
    // Detection already prefers the tracked runtime; offer the plain one too.
    const ordinary =
      requested === "auto"
        ? await detectHookIntegration(repositoryRoot, "husky", hookCommand)
        : detected;
    offered.integrations.set("husky", ordinary);
    offered.integrations.set("tracked", tracked);
    offered.integrations.set(
      "repository",
      ordinary.activation.runtimeTracking === "ordinary" ||
        ordinary.activation.runtimeTracking === "partial"
        ? ordinary
        : await detectHookIntegration(
            repositoryRoot,
            "repository",
            hookCommand,
          ),
    );
    offered.choices = ["none", "husky", "repository", "tracked"];
    if (
      requested === "auto" &&
      tracked.hook === "husky" &&
      tracked.activation.runtimeTracking === "tracked"
    )
      offered.selection = "tracked";
  } catch {
    // Refreshing ordinary Husky must remain available for custom runtimes.
  }
}

export async function resolveInteractiveHookChoices(
  request: HookChoiceRequest,
): Promise<Readonly<InteractiveHookChoices>> {
  const { repositoryRoot, requested, detected } = request;
  const offered: InteractiveHookChoices = {
    integrations: new Map([
      [detected.hook, detected],
      ["none", await detectHookIntegration(repositoryRoot, "none")],
    ]),
    selection: detected.hook,
    choices: detected.hook === "none" ? ["none"] : ["none", detected.hook],
    limitations: [],
  };
  if (requested === "auto" && detected.hook === "raw") {
    await offerSharedHooks(request, offered);
  } else if (
    (requested === "auto" || requested === "husky") &&
    detected.hook === "husky"
  ) {
    await offerHuskyHooks(request, offered);
  } else if (requested === "tracked") {
    offered.integrations.set("tracked", detected);
    offered.selection = "tracked";
    offered.choices = ["none", "tracked"];
  }
  return offered;
}
