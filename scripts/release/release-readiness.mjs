import { exactVersion } from "../../plugins/swarm/scripts/download-cli.mjs";
import { NPM_REGISTRY, PACKAGE_NAME } from "../shared/package-identity.mjs";

const OWNER_ACTION =
  "Release blocked: add the canonical HTTPS repository.url, homepage, and bugs.url to package.json and configure the matching Git remote.";
const PACKAGE_ACTION =
  "Release blocked: package name, version, access, and registry must identify the public zedbee release.";

/** npm accepts a link either as text or as an object with a url. */
function linkUrl(value) {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && typeof value.url === "string") {
    return value.url;
  }
  return undefined;
}

function canonicalHttps(value) {
  if (typeof value !== "string" || !value.startsWith("https://")) {
    return undefined;
  }
  try {
    const url = new URL(value);
    if (
      url.username !== "" ||
      url.password !== "" ||
      url.hostname === "example.com" ||
      url.hostname.endsWith(".example.com") ||
      /(?:todo|placeholder|your[-_]?org)/iu.test(url.href)
    ) {
      return undefined;
    }
    return url;
  } catch {
    return undefined;
  }
}

function normalizedRepository(value) {
  if (typeof value !== "string") return undefined;
  let normalized = value.trim();
  const ssh = /^git@([^:]+):(.+)$/u.exec(normalized);
  if (ssh !== null) normalized = `https://${ssh[1]}/${ssh[2]}`;
  normalized = normalized.replace(/^git\+/u, "");
  const url = canonicalHttps(normalized);
  if (url === undefined || url.search !== "" || url.hash !== "") {
    return undefined;
  }
  url.pathname = url.pathname.replace(/\.git\/?$/u, "").replace(/\/$/u, "");
  return url;
}

function sameRepository(left, right) {
  return left.origin === right.origin && left.pathname === right.pathname;
}

function repositoryPage(repository, page) {
  if (page === undefined || page.origin !== repository.origin) return false;
  return (
    page.pathname === repository.pathname ||
    page.pathname.startsWith(`${repository.pathname}/`)
  );
}

export function releaseReadiness(packageJson, remoteUrls) {
  const publishConfig = packageJson?.publishConfig;
  if (
    packageJson?.name !== PACKAGE_NAME ||
    typeof packageJson?.version !== "string" ||
    packageJson.version === "0.0.0" ||
    !exactVersion(packageJson.version) ||
    publishConfig?.access !== "public" ||
    publishConfig?.registry !== `${NPM_REGISTRY}/`
  ) {
    return Object.freeze({ ready: false, message: PACKAGE_ACTION });
  }
  const repository = normalizedRepository(linkUrl(packageJson?.repository));
  const homepage = canonicalHttps(packageJson?.homepage);
  const bugs = canonicalHttps(linkUrl(packageJson?.bugs));
  const remotes = Array.isArray(remoteUrls)
    ? remoteUrls.map(normalizedRepository).filter(Boolean)
    : [];
  const related =
    repository !== undefined &&
    (homepage?.href === "https://zedbee.dev/" ||
      repositoryPage(repository, homepage)) &&
    repositoryPage(repository, bugs) &&
    remotes.some((remote) => sameRepository(repository, remote));
  return related
    ? Object.freeze({ ready: true })
    : Object.freeze({ ready: false, message: OWNER_ACTION });
}

export function assertReleaseTag(version, ref = process.env.GITHUB_REF ?? "") {
  if (ref.startsWith("refs/tags/") && ref !== `refs/tags/v${version}`) {
    throw new Error(
      `Release tag ${ref.slice("refs/tags/".length)} does not match package version ${version}.`,
    );
  }
}

export function assertPerformanceEvidence(env = process.env) {
  if (env.ZEDBEE_PERFORMANCE_EVIDENCE !== "verified") {
    throw new Error(
      "Release blocked: successful same-job base-versus-head performance comparison is required; benchmark smoke measurements are not regression evidence.",
    );
  }
}
