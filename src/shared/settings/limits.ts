import { DAY, KIB, MIB, MINUTE, SECOND } from "./units.js";

type ReadonlyGroups<T> = { readonly [Group in keyof T]: Readonly<T[Group]> };

function limits<T extends Record<string, Record<string, number>>>(
  groups: T,
): ReadonlyGroups<T> {
  return groups;
}

/**
 * Every safety limit, timeout and batch size Swarm uses, grouped by the part
 * that needs it. Names end in their unit; a name without one is a count.
 * Limits a project can change live in its configuration file instead.
 */
export const LIMITS = limits({
  /** Files read from a project outside a particular check. */
  files: {
    manifestBytes: MIB,
    configBytes: MIB,
    editorConfigBytes: 256 * KIB,
    hookBytes: 64 * KIB,
    repositoryDataBytes: 16 * MIB,
    managedJsonBytes: 64 * MIB,
    readChunkBytes: 64 * KIB,
  },
  /** How many operations run at once. */
  concurrency: {
    fileReads: 16,
    metadataReads: 32,
    fileDigests: 8,
    sourcePairs: 8,
    fallbackDigests: 4,
  },
  /** Child processes of any kind. */
  processes: {
    terminationGraceMs: 2 * SECOND,
    pollMs: 20,
    /** Longest delay a Node timer accepts. */
    timerMs: 2 ** 31 - 1,
    listingBytes: 4 * MIB,
  },
  git: {
    outputBytes: 64 * MIB,
    diagnosticBytes: 100_000_000,
    indexQueryBytes: 64 * KIB,
    workloadBytes: MIB,
    /** Kept below the shortest command-line limit of supported systems. */
    argumentBytes: 24_000,
    symlinkTargetBytes: MIB,
    batchHeaderBytes: 160,
    /** How much of a blob is kept to recognize a Git LFS pointer. */
    lfsPointerPrefixBytes: 8 * KIB,
  },
  /** What a finding or report may contain. */
  results: {
    /** An identity may join several long paths and a dependency ancestry. */
    identityLength: 128 * KIB,
    /** Paths are bounded by Unicode code points, not UTF-16 units. */
    pathCodePoints: 4_096,
    pathSegmentCodePoints: 255,
    excerptCodePoints: 500,
    coverageSamples: 10,
    parseFailures: 256,
    valuePreviewCodePoints: 240,
    patternPreviews: 3,
    patternPreviewCodePoints: 80,
    /** Patterns in the settings that match nothing. */
    unmatchedPatterns: 10,
    lineDiffMs: 2 * SECOND,
  },
  /** Analysis kept in memory and shared between checks in one scan. */
  analysisReuse: { retainedBytes: 384 * MIB },
  /**
   * Memory that waiting requests may hold, by a deliberately high estimate. Four
   * checks of a commit that changes 10,000 files come to roughly 100 MiB.
   */
  analyzerJobs: { requestBytes: 256 * MIB },
  diagnosticDetails: {
    /** Files named in the message about one import cycle. */
    cycleFiles: 8,
    messageLength: 4_096,
    entries: 4_096,
    proseBytes: MIB,
    sourceBytes: 8 * MIB,
  },
  /** Source sent to an analyzer worker in one request. */
  sourceCapture: {
    files: 20_000,
    entries: 40_000,
    pathBytes: 4 * MIB,
    fileBytes: 8 * MIB,
    totalBytes: 32 * MIB,
    metadataUnits: 16 * MIB,
  },
  sourceMoves: {
    files: 128,
    fileBytes: 512 * KIB,
    totalBytes: 4 * MIB,
    entities: 10_000,
    tokens: 250_000,
    runMs: 2 * SECOND,
  },
  /** Installed files recorded so a cached result can be checked later. */
  dependencyInputs: {
    probes: 50_000,
    bytes: 64 * MIB,
    fileBytes: 8 * MIB,
    names: 20_000,
    metadataBytes: 32 * MIB,
  },
  installedPackages: { configBytes: 64 * KIB },
  /** Work allowed when deciding which TypeScript projects a change affects. */
  compilerScope: {
    workspaces: 1_000,
    /** For each workspace, as are the lookups below. */
    configFiles: 64,
    /** Includes candidate paths that turn out not to exist. */
    configLookups: 192,
    configBytes: 64 * KIB,
    totalConfigBytes: 4 * MIB,
    sourceBytes: MIB,
  },
  duplication: { sourceBytes: 8 * MIB },
  observationCache: { entries: 256, bytes: 64 * MIB, lookupBytes: 4 * MIB },
  /** Private copies of a project that its own tools run in. */
  mirror: { fileBytes: 32 * MIB, dependencyLinks: 1_024 },
  projectPrettier: {
    entryBytes: 8 * MIB,
    messageBytes: 8 * MIB,
    sourceBytes: 4 * MIB,
    identityFileBytes: 64 * MIB,
    inventoryFiles: 20_000,
    classificationEntries: 128,
    readyTimeoutMs: 10 * SECOND,
    closeGraceMs: 2 * SECOND,
    importBytes: 128 * MIB,
    importEntries: 20_000,
    importPackages: 1_024,
    importLookupDepth: 64,
    importOverrides: 256,
    importLimitations: 64,
    importLimitationLength: 1_024,
    importEdges: 4_096,
    ignoreLines: 10_000,
    failureMessageLength: 4_096,
  },
  projectEslint: {
    /** A run gets the first time, plus some per file, up to the maximum. */
    baseRunMs: 30 * SECOND,
    fileRunMs: 250,
    maxRunMs: 10 * MINUTE,
    messageBytes: 16 * MIB,
    files: 20_000,
    diagnostics: 50_000,
    entryBytes: 16 * MIB,
  },
  python: {
    runMs: 30 * SECOND,
    outputBytes: 16 * MIB,
    fileBytes: 4 * MIB,
    probeMs: 10 * SECOND,
    probeOutputBytes: 64 * KIB,
    downloadMs: 60 * SECOND,
    parserBytes: MIB,
    runtimeBytes: 64 * MIB,
    sourceBytes: 2 * MIB,
    sessionBytes: 16 * MIB,
  },
  deadCode: {
    reportBytes: 64 * MIB,
    exportTargetDepth: 32,
    htmlBytes: 256 * KIB,
    syntaxNodes: 16_384,
  },
  /** As large as a readable lockfile, which often passes 1 MiB. */
  secrets: { fileBytes: 8 * MIB },
  lockfiles: {
    bytes: 8 * MIB,
    dependencies: 10_000,
    nesting: 128,
    nodes: 100_000,
    stringLength: 8_192,
    packageNameLength: 214,
    packageVersionLength: 256,
    dependencyPathLength: 128,
  },
  osv: {
    batchSize: 1_000,
    batchConcurrency: 4,
    queries: 20_000,
    responseBytes: 4 * MIB,
    requestMs: 15 * SECOND,
    /** `doctor` only checks that the service answers. */
    probeMs: 5 * SECOND,
  },
  fixes: {
    fileBytes: 4 * MIB,
    previewBytes: 64 * MIB,
    previewConcurrency: 8,
    statusPathBytes: 24 * KIB,
    characterDiffMs: SECOND,
    /** File actions the interactive confirmation can show at once. */
    confirmationFiles: 12,
    compactDetails: 25,
  },
  abandonedFolders: {
    /** Far longer than any scan, so a running one never loses its files. */
    ageMs: DAY,
    /** How many one scan removes, so a large backlog does not delay it. */
    perScan: 4,
  },
  doctor: {
    workspaces: 512,
    declarations: 8_192,
    probes: 4_096,
    ancestors: 64,
    reportedGaps: 8,
  },
  reports: {
    stateBytes: MIB,
    stateReports: 10_000,
    lockTimeoutMs: 2 * SECOND,
    lockRetryMs: 25,
    scheduleSlots: 4_096,
    cleanupBatch: 64,
    registrationProbes: 128,
    registrationBytes: 2 * KIB,
    /** Longest scan time kept as a reference for later scans. */
    timingMs: DAY,
  },
  terminal: {
    framesPerSecond: 30,
    animationFrameMs: 80,
    minimumDisplayMs: 400,
    progressDelayMs: 3 * SECOND,
    progressIntervalMs: 30 * SECOND,
  },
  service: {
    /** What Unix allows for a socket path, without its closing zero byte. */
    socketPathBytes: 103,
    startupMs: 30 * SECOND,
    handshakeMs: 10 * SECOND,
    /** How long a connected command may take to confirm a step. */
    acknowledgementMs: 10 * SECOND,
    pollMs: 25,
    frameBytes: 16 * MIB,
    handshakeFrameBytes: 4 * KIB,
    bufferedBytes: 64 * MIB,
    resultBytes: 128 * MIB,
    retainedResultBytes: 256 * MIB,
    resultChunkBytes: 256 * KIB,
    writeChunkBytes: MIB,
    installedFiles: 100_000,
    installedPackages: 2_048,
    installedDirectories: 20_000,
    installedManifestBytes: MIB,
  },
  /** Bounds shared with the telemetry service's contract. */
  telemetry: {
    count: 1_000_000,
    durationMs: 7 * DAY,
    /** The event queue and its detail files expire together. */
    retentionMs: 7 * DAY,
    queuedEvents: 100,
    queueBytes: 256 * KIB,
    requestBytes: 60 * KIB,
    requestMs: 2 * SECOND,
    flushMs: SECOND,
    detailBytes: 17_000,
    temporaryFileMs: MINUTE,
    workerMs: 5 * SECOND,
    /** How long a command waits while another one saves its events. */
    busyMs: 50,
    busyRetryMs: 2,
  },
  updates: {
    refreshMs: DAY,
    maxAgeMs: 7 * DAY,
    requestMs: 2_500,
    responseBytes: 64 * KIB,
    cacheBytes: 4 * KIB,
    workerMs: 5 * SECOND,
  },
});
