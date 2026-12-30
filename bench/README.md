# Zedbee benchmark history

This is the single record of benchmark results and the environments that produced them. Runs are retained in chronological order; updates append a dated entry instead of replacing earlier measurements.

## Reading changes over time

Each run has its own machine details and timing tables. A change table compares it with the previous entry having matching CPU, memory, OS, architecture, Node version, and hosted-runner details. Positive changes mean slower; negative changes mean faster. Different environments are separate series, so the original GitHub run and the Mac run are not evidence of a code speedup or slowdown.

The original GitHub measurements have an unrecorded date and incomplete environment information. They remain visible as historical results and are not used for automatic regression comparisons.

## Run and record

Run `npm run benchmark` to compare against the latest entry with a matching recorded environment. With no matching entry, the command reports that a comparison is unavailable; it does not silently pass or compare with another machine.

Run `npm run benchmark:update` to measure and append a new entry, then review and commit this file. Existing entries remain unchanged. The comparison fails when a phase is both more than 25% and more than 250 ms slower. Recording a new entry is not proof that a regression has been fixed; review the changes before accepting it as the next reference.

## Correctness and release gates

### Snapshot preparation and complete CLI comparison

After building two clean checkouts with their locked dependencies, run the same external harness against both:

```sh
node --experimental-strip-types bench/snapshot-preparation.mts \
  --baseline-root /absolute/path/to/base \
  --implementation-root /absolute/path/to/candidate \
  --output /absolute/path/to/private-results.json
```

The default matrix uses 100, 4,000 and 20,000 generated files, JSON/TypeScript/config edits and a large unchanged blob. It records 15 alternating paired samples after a discarded warm-up. Preparation samples use fresh local processes. Complete CLI samples cross observation-store off/cold/warm with local/cold-service/warm-service execution. Each CLI sample owns an installation, cache directory and service namespace; warm state is primed with that same build outside the timer. The harness verifies actual observation hits and service sessions/reuse. Off mode bypasses observation-store reads/writes through the benchmark preloader; cache-key computation remains part of the measured CLI path.

`--kind preparation` or `--kind cli` selects one measurement family. `--sizes`, `--scenarios`, `--cache-modes`, `--executor-modes` and `--samples` restrict a diagnostic run; restricted or smoke runs do not establish the complete matrix. Preparation timing includes cleanup and selected-index capture. Each fresh child's peak RSS is reported in bytes. A separate 100 ms process-tree sampler includes discovered CLI/service descendants and priming; unavailable platforms or missed samples are explicitly unverified. Neither mode claims an OS disk-cache flush.

The paired gates require distinct clean commits and recorded baseline/candidate identities. Use `--baseline-commit` and `--candidate-commit` to verify specific resolved object IDs; CI supplies both. The harness rechecks the identities after sampling. Older artifacts without the recorded selection require a new paired run.

Retain raw distributions and implementation/harness identities. Compute p95 by nearest rank (the maximum at 15 samples); do not silently drop outliers. Compare reports as well as timing, and verify every required platform before treating an optimization as ready for integration. These measurements are independent of the historical phase benchmarks and their existing gates below.

The opt-in CI workflow accepts `snapshot_baseline`, an explicit baseline commit/ref. When supplied, additional jobs run the primary 4,000-file JSON preparation comparison on Windows, macOS and Linux with Node 22 and 24. Each job installs/builds both revisions, retains 15 paired raw samples, and enforces at least 25% median snapshot improvement, the total-time regression thresholds, and at most 16 MiB additional peak RSS. `bench/snapshot-gates.mts` can assess the same artifact locally. This primary gate does not certify the full fixture/cache/service matrix; restricted evidence is labelled accordingly.

Set the manual `snapshot_extended` input alongside `snapshot_baseline` to run the full 120-cell fixture/cache/executor matrix on isolated Linux Node 24 runners. Each job compares both builds sequentially on the same runner and retains 15 paired samples and its gate decision. Twelve preparation cells and 108 CLI cells cover the three sizes, four scenarios, and all nine cache/executor combinations. Platform coverage remains the separate primary gate on Linux, macOS, and Windows with Node 22/24; the extended matrix does not claim every combination on every platform. No workflow is enabled automatically.

`npm run verify` measures benchmark phases in explicit smoke mode. Smoke reports that no regression comparison ran, so correctness verification works without an archived baseline for the current operating system or runner.

CI and release workflows separately measure the previous reachable release and the current revision sequentially on the same runner and Node version, each built with its own locked dependencies. Before an initial release, the first parent is used. Comparable common phases use the same 25% and 250 ms thresholds; missing or incompatible measurements cannot pass. New or removed phases are reported as unavailable. Raw measurements and the comparison are retained as workflow artifacts. Release publication requires successful performance and cross-platform verification jobs.

## Measurement method

Each timing is a median: three samples in the first batch, then five in the subsequent batch. Repeated phase samples share one fixture-scoped analysis session; final session cleanup is outside phase timings. These are not complete CLI timings. coldMs/warmMs are historical field names, not fresh/warm process guarantees. Historical Secretlint and OSV substitutions remain; the snapshot phase measures cache-key hashing, not Git materialization.

The small fixture exercises individual analyzers. The monorepo fixture has a root workspace and 12 package workspaces. These synthetic measurements are not a promise of real-project scan speed. Run under similar load and record any relevant VM or machine changes. Source commits are recorded because the harness and analyzers can change too.

## GitHub-hosted runner reference

For public repositories, GitHub lists these standard runners (checked September 30, 2026):

| Runner label     | CPU allocation    | Memory | Architecture |
| ---------------- | ----------------- | ------ | ------------ |
| `ubuntu-latest`  | 4 CPUs            | 16 GB  | x64          |
| `windows-latest` | 4 CPUs            | 16 GB  | x64          |
| `macos-latest`   | 3 CPUs (Apple M1) | 7 GB   | arm64        |

Source: [GitHub-hosted runners reference](https://docs.github.com/en/actions/reference/runners/github-hosted-runners#standard-github-hosted-runners-for-public-repositories). Private-repository allocations can differ. This is reference information, not a reconstruction of the original run's unknown configuration.

## Run: Historical GitHub Actions — measurement date unrecorded

### Measurement environment

| Detail                          | Recorded value                                                                                                                                                                                           |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Origin                          | GitHub Actions (maintainer-confirmed). These timings were included in the initial public commit 3b12487. The exact run, runner image, hardware, Node.js version, and measurement date were not recorded. |
| Measured at (UTC)               | Not recorded                                                                                                                                                                                             |
| Source commit                   | Not recorded                                                                                                                                                                                             |
| Uncommitted changes             | Not recorded                                                                                                                                                                                             |
| Node.js                         | Not recorded                                                                                                                                                                                             |
| Platform / architecture         | Not recorded                                                                                                                                                                                             |
| OS version / release            | Not recorded                                                                                                                                                                                             |
| CPU                             | Not recorded                                                                                                                                                                                             |
| Logical CPUs                    | Not recorded                                                                                                                                                                                             |
| Memory visible to process (GiB) | Not recorded                                                                                                                                                                                             |

### Results

#### small fixture

| Phase                            | First batch (ms) | Subsequent batch (ms) |
| -------------------------------- | ---------------: | --------------------: |
| Snapshot cache-key hashing       |            0.752 |                0.6801 |
| Inspection                       |           0.5698 |                0.4869 |
| Structural security (collection) |            2.641 |                3.2858 |
| Attribution                      |           0.0607 |                0.0099 |
| Rendering                        |            0.008 |                0.0061 |
| Formatting                       |            2.496 |                1.7967 |
| Lint                             |          544.959 |              514.8498 |
| Types                            |         524.0171 |              496.3678 |
| Cyclomatic complexity            |          11.7068 |                2.6155 |
| Readability complexity           |           2.3962 |                2.0878 |
| Structural security              |           2.5558 |                2.7932 |
| Secrets                          |           1.5106 |                1.3629 |
| Duplication                      |          65.4085 |               63.2641 |
| Dependency architecture          |           9.4142 |                8.1687 |
| Dead code                        |           254.12 |              251.3045 |
| React correctness                |           6.4753 |                2.4984 |
| React accessibility              |           1.7105 |                1.3366 |
| Vulnerabilities                  |           0.0108 |                0.0094 |

#### monorepo fixture

| Phase                            | First batch (ms) | Subsequent batch (ms) |
| -------------------------------- | ---------------: | --------------------: |
| Snapshot cache-key hashing       |           5.1678 |                5.3009 |
| Inspection                       |           5.0435 |                4.8167 |
| Structural security (collection) |           5.6025 |                5.6527 |
| Attribution                      |           0.0382 |                 0.018 |
| Rendering                        |           0.0063 |                 0.004 |

### Change from previous matching environment

No earlier run has matching recorded environment details. These measurements establish a starting point for this environment.

## Run: 2026-09-30T20:21:15.475Z — MacBook / Apple M5 Max / 128 GiB

### Measurement environment

| Detail                          | Recorded value                                                                                                 |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Origin                          | Local run                                                                                                      |
| Measured at (UTC)               | 2026-09-30T20:21:15.475Z                                                                                       |
| Machine                         | MacBook                                                                                                        |
| Source commit                   | 3b8af7b7b72827a088ffc61fddcfada7d91a12a1                                                                       |
| Uncommitted changes             | No                                                                                                             |
| Node.js                         | v24.15.0                                                                                                       |
| Platform / architecture         | darwin / arm64                                                                                                 |
| OS version / release            | Darwin Kernel Version 25.3.0: Wed Jan 28 20:54:38 PST 2026; root:xnu-12377.91.3~2/RELEASE_ARM64_T6050 / 25.3.0 |
| CPU                             | Apple M5 Max                                                                                                   |
| Logical CPUs                    | 18                                                                                                             |
| Memory visible to process (GiB) | 128.00                                                                                                         |

### Results

#### small fixture

| Phase                            | First batch (ms) | Subsequent batch (ms) |
| -------------------------------- | ---------------: | --------------------: |
| Snapshot cache-key hashing       |           1.1705 |                1.0981 |
| Inspection                       |           0.6265 |                0.7001 |
| Structural security (collection) |            2.355 |                 2.246 |
| Attribution                      |           0.0166 |                0.0092 |
| Rendering                        |            0.008 |                0.0055 |
| Formatting                       |           2.5953 |                 1.683 |
| Lint                             |         461.8162 |               443.141 |
| Types                            |          439.387 |              444.1414 |
| Cyclomatic complexity            |           2.0851 |                1.7417 |
| Readability complexity           |           1.6851 |                1.5564 |
| Structural security              |           2.4778 |                2.2638 |
| Secrets                          |           1.1947 |                1.1425 |
| Duplication                      |          65.7313 |               62.8018 |
| Dependency architecture          |          11.3818 |                9.7075 |
| Dead code                        |         352.4295 |              286.4817 |
| React correctness                |           17.192 |                7.2865 |
| React accessibility              |           3.3707 |                3.1292 |
| Vulnerabilities                  |           0.0083 |                 0.007 |

#### monorepo fixture

| Phase                            | First batch (ms) | Subsequent batch (ms) |
| -------------------------------- | ---------------: | --------------------: |
| Snapshot cache-key hashing       |           9.7006 |                8.6338 |
| Inspection                       |           5.8399 |                5.7397 |
| Structural security (collection) |            9.306 |                9.2745 |
| Attribution                      |           0.0365 |                0.0163 |
| Rendering                        |           0.0079 |                 0.004 |

### Change from previous matching environment

No earlier run has matching recorded environment details. These measurements establish a starting point for this environment.

## Run: 2026-09-30T20:32:25.190Z — MacBook / Apple M5 Max / 128 GiB

### Measurement environment

| Detail                          | Recorded value                                                                                                 |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Origin                          | Local run                                                                                                      |
| Measured at (UTC)               | 2026-09-30T20:32:25.190Z                                                                                       |
| Machine                         | MacBook                                                                                                        |
| Source commit                   | d268a90fd55834baacb352b0c5d1d4d0c1f06793                                                                       |
| Uncommitted changes             | No                                                                                                             |
| Node.js                         | v24.15.0                                                                                                       |
| Platform / architecture         | darwin / arm64                                                                                                 |
| OS version / release            | Darwin Kernel Version 25.3.0: Wed Jan 28 20:54:38 PST 2026; root:xnu-12377.91.3~2/RELEASE_ARM64_T6050 / 25.3.0 |
| CPU                             | Apple M5 Max                                                                                                   |
| Logical CPUs                    | 18                                                                                                             |
| Memory visible to process (GiB) | 128.00                                                                                                         |

### Results

#### small fixture

| Phase                            | First batch (ms) | Subsequent batch (ms) |
| -------------------------------- | ---------------: | --------------------: |
| Snapshot cache-key hashing       |           1.0405 |                 1.021 |
| Inspection                       |           0.6716 |                0.6145 |
| Structural security (collection) |           2.2079 |                 2.041 |
| Attribution                      |           0.0178 |                0.0093 |
| Rendering                        |           0.0084 |                0.0056 |
| Formatting                       |           2.8307 |                2.0808 |
| Lint                             |         465.8773 |               479.009 |
| Types                            |         455.8991 |              450.6692 |
| Cyclomatic complexity            |           1.9582 |                1.6353 |
| Readability complexity           |           1.5681 |                 1.689 |
| Structural security              |           2.4142 |                2.2755 |
| Secrets                          |           1.0803 |                0.9915 |
| Duplication                      |          83.7376 |               65.2114 |
| Dependency architecture          |          13.2444 |               10.2828 |
| Dead code                        |         304.9942 |              293.0109 |
| React correctness                |           9.3946 |                8.0042 |
| React accessibility              |           3.8919 |                3.2075 |
| Vulnerabilities                  |           0.0092 |                0.0068 |

#### monorepo fixture

| Phase                            | First batch (ms) | Subsequent batch (ms) |
| -------------------------------- | ---------------: | --------------------: |
| Snapshot cache-key hashing       |           9.0416 |                9.0011 |
| Inspection                       |           5.3825 |                5.3933 |
| Structural security (collection) |           8.9623 |                8.9561 |
| Attribution                      |           0.0388 |                0.0173 |
| Rendering                        |           0.0079 |                0.0044 |

### Change from previous matching environment

Compared with: 2026-09-30T20:21:15.475Z — MacBook / Apple M5 Max / 128 GiB.

| Fixture / phase                             |    First batch change | Subsequent batch change |
| ------------------------------------------- | --------------------: | ----------------------: |
| small / Snapshot cache-key hashing          |    -0.13 ms (-11.11%) |     -0.0771 ms (-7.02%) |
| small / Inspection                          |   +0.0451 ms (+7.20%) |    -0.0856 ms (-12.23%) |
| small / Structural security (collection)    |   -0.1471 ms (-6.25%) |      -0.205 ms (-9.13%) |
| small / Attribution                         |   +0.0012 ms (+7.23%) |     +0.0001 ms (+1.09%) |
| small / Rendering                           |   +0.0004 ms (+5.00%) |     +0.0001 ms (+1.82%) |
| small / Formatting                          |   +0.2354 ms (+9.07%) |    +0.3978 ms (+23.64%) |
| small / Lint                                |   +4.0611 ms (+0.88%) |     +35.868 ms (+8.09%) |
| small / Types                               |  +16.5121 ms (+3.76%) |     +6.5278 ms (+1.47%) |
| small / Cyclomatic complexity               |   -0.1269 ms (-6.09%) |     -0.1064 ms (-6.11%) |
| small / Readability complexity              |    -0.117 ms (-6.94%) |     +0.1326 ms (+8.52%) |
| small / Structural security                 |   -0.0636 ms (-2.57%) |     +0.0117 ms (+0.52%) |
| small / Secrets                             |   -0.1144 ms (-9.58%) |     -0.151 ms (-13.22%) |
| small / Duplication                         | +18.0063 ms (+27.39%) |     +2.4096 ms (+3.84%) |
| small / Dependency architecture             |  +1.8626 ms (+16.36%) |     +0.5753 ms (+5.93%) |
| small / Dead code                           | -47.4353 ms (-13.46%) |     +6.5292 ms (+2.28%) |
| small / React correctness                   |  -7.7974 ms (-45.35%) |     +0.7177 ms (+9.85%) |
| small / React accessibility                 |  +0.5212 ms (+15.46%) |     +0.0783 ms (+2.50%) |
| small / Vulnerabilities                     |  +0.0009 ms (+10.84%) |     -0.0002 ms (-2.86%) |
| monorepo / Snapshot cache-key hashing       |    -0.659 ms (-6.79%) |     +0.3673 ms (+4.25%) |
| monorepo / Inspection                       |   -0.4574 ms (-7.83%) |     -0.3464 ms (-6.04%) |
| monorepo / Structural security (collection) |   -0.3437 ms (-3.69%) |     -0.3184 ms (-3.43%) |
| monorepo / Attribution                      |   +0.0023 ms (+6.30%) |      +0.001 ms (+6.13%) |
| monorepo / Rendering                        |          0 ms (0.00%) |    +0.0004 ms (+10.00%) |

## Change-aware comparison

After building both packages, run `node bench/change-aware-analysis.mjs --reference /absolute/installed/reference --candidate /absolute/installed/candidate --samples 10 --workers 2 --mode cold`. Modes: `cold` creates a fresh executor with observation caching disabled; `warm-engine` reuses an executor with observation caching disabled; `warm-cache` reuses executor and observation cache. Warm-up samples are excluded. Cold does not flush OS filesystem caches. Counts/outcomes are correctness evidence; medians and p90 are exploratory samples. This harness does not run in consumer commit hooks. Its in-process memory field is explicitly unavailable; use the external process-tree benchmark for attributable memory.

`--scenario type-regression` selects one scenario; `--diagnostics` captures candidate timing summaries for each sample. Warm-cache uses an isolated fixture/package-specific observation store and records hit/miss counts, rather than relying on a user cache. Package hashes cover the compiled dist tree and package manifest.

`--parallel 2` stages the same change in two separate linked worktrees and scans them through one executor. `elapsedMs` covers the whole group, `scanDurationsMs` contains individual scan durations, and `durationMs` retains the first report's duration for compatibility. Every sample asserts the expected outcome; source regressions must include an actual TypeScript assignment finding. Candidate non-source scenarios reject irrelevant compiler jobs.

## Committed-change CLI experiments

`commit-scan-performance.mts` invokes an explicit built CLI against a disposable repository whose HEAD is the requested baseline and whose index equals the requested target commit. It refuses mismatched Git state, output inside the measured repository/installation, or an existing output directory. It never fetches a CLI or runs an installer.

```sh
node --experimental-strip-types bench/commit-scan-performance.mts --cli /path/to/installation/dist/cli.js --repository /private/disposable-copy --baseline BASE_SHA --target TARGET_SHA --execution local --cache fresh --samples 3 --output /private/evidence/new-run
```

For a recorded merge commit, use its first parent as the baseline and stage the exact merge tree in the disposable copy. Run the harness with `--comparison commit` and `--comparison merge` in separate output directories. The merge mode passes the validated incoming parents through Git's hook environment and verifies the parents in each report. Measurements include per-parent and union path counts. Compare check coverage and exit status before comparing elapsed time.

Execution is `local` or `service`; cache mode is `uncached`, `fresh` or `warm`. Uncached mode requires the selected CLI's `--no-cache` option; historical installations without it must be measured in supported modes. Fresh/uncached samples start a fresh private service and cache state. Warm measurements share state after an excluded priming run; this does not guarantee that every analyzer stays loaded. Process-local telemetry/update requests are disabled for synthetic measurements, without changing saved user preferences.

Reports, safe CLI diagnostics, individual wall times, medians and bounded owned-process ancestry are saved only to the explicit private output directory. Process sampling records executable roles rather than arguments, can miss short-lived/reparented children, and is marked partial when unavailable (including Windows); use `--process-sampling off` to disable it. `--load-label idle|controlled` labels an experiment, not a guarantee about other sessions. Compare findings/outcomes separately from elapsed time, and keep full-suite/package-installation tests out of timing intervals.

Cache-off snapshot samples use the CLI’s `--no-cache` flag and record zero cache reads and writes. Older off-mode samples that recorded cache reads measured forced misses and must be compared separately. Benchmark medians average the two middle values for even sample counts. Older change-aware reports used the upper middle value and should be recalculated from their raw samples before comparison.
