import assert from "node:assert/strict";
import { lt, rcompare, valid } from "semver";
import { gitOutput } from "../../shared/run-command.mjs";

/** Every published release a consumer may upgrade from, pinned by its hash. */
const PRIOR_RELEASES = Object.freeze({
  "0.1.0-beta.15":
    "sha512-fMFVnN6GA4ACYQNyNcSYANnq37aZxBmWV0/P0xGa7tVDzdYQxSQqpTdxl8lG8LxWy099IMTfu2G6nx+tquRIbg==",
  "0.1.0-beta.18":
    "sha512-OFs3AP8RuF2Yu/XOsapCv1PfnWeAVjMYR/bT3osmL8WyUFpwpeN8wC208OtVleb1z8BTiXkymF1CZJK7SSBPlA==",
  "0.1.0-beta.19":
    "sha512-0DRp50E7OVIsoLZOu++PlsyAMSYmHu7avihtH936j5hCXCv9cN4+ks08iNKktLm6jLF2EGW9buGk48Whjj7CHQ==",
  "0.1.0-beta.20":
    "sha512-rhIbzcamxSH6vhCsFOR38uaxbMIZ5VkgIcc2cGlX0MX+Xr1+p6UF3qxJ092IoKUFCW6GiYdzrCoTh1bP8McPGQ==",
  "0.1.0-beta.21":
    "sha512-3T6CJWOi2v4Oqr6bB8Rah16nV+6ZCfqPh8z9ZFbAYbZAcOdLXedFRbPMGsDO3oQVQu+0HCs1hBwjdrOuaLSGeA==",
  "0.1.0-beta.22":
    "sha512-Kx/TMgFkUxotRiu+O+alztLQ32nD+lMZzVYz4eW2b0RYw9+PNdWRcLjP0TL/7kdVMT1zQpa7xCv4FZylHg9pgA==",
  "0.1.0-beta.23":
    "sha512-d9cWfXO8i9ItPhG299sK9MRpJ/K6qJ1k4cGumuEHcPjlrxU3GkPhDq2aa3kiVl+zUsC/N0lt2Pl/7dyMkEZ6nQ==",
  "0.1.0-beta.24":
    "sha512-bMPxxbJqjoVjrAFvWlHNAwcyQO480Ci6frb/Hsp24O8VOogdm959OOIzyCxmwbzrVrPc+4n34TQ2HgNINcTAkg==",
});

export function previousUpgradeVersions(version) {
  return Object.keys(PRIOR_RELEASES).filter((previous) =>
    lt(previous, version),
  );
}

export function priorReleaseIntegrity(version) {
  return PRIOR_RELEASES[version];
}

export function assertPredecessorCoverage(root, version) {
  assert.equal(
    gitOutput(root, ["rev-parse", "--is-shallow-repository"]),
    "false",
    "Release verification requires complete Git history.",
  );
  const prior = gitOutput(root, ["tag", "--list", "v*"])
    .split("\n")
    .map((tag) => tag.slice(1))
    .filter((tag) => valid(tag) === tag && lt(tag, version))
    .sort(rcompare)[0];
  assert.ok(
    prior && Object.hasOwn(PRIOR_RELEASES, prior),
    "Pin the immediate predecessor release before rehearsing an upgrade.",
  );
}
