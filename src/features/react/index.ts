/** Loads the analyzer only when a worker runs this check. */
export async function loadReactCorrectnessAdapter() {
  return (await import("./domain/correctness-adapter.js"))
    .reactCorrectnessAdapter;
}

/** Loads the analyzer only when a worker runs this check. */
export async function loadReactAccessibilityAdapter() {
  return (await import("./domain/accessibility-adapter.js"))
    .reactAccessibilityAdapter;
}
