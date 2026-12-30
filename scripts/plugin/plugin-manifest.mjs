import { PACKAGE_LICENSE } from "../shared/package-identity.mjs";

export function claudeManifest(manifest) {
  const { extensions, $schema, ...identity } = manifest;
  return {
    ...identity,
    displayName: extensions["com.openai"].interface.displayName,
    icon: extensions["com.openai"].interface.logo,
    documentationUrl: "https://zedbee.dev/docs",
    supportUrl: `${manifest.repository}/issues`,
    privacyPolicyUrl: extensions["com.openai"].interface.privacyPolicyURL,
    termsOfServiceUrl: extensions["com.openai"].interface.termsOfServiceURL,
  };
}

export function assertPluginIdentity(manifest) {
  if (
    manifest.name !== "swarm" ||
    !/^\d+\.\d+\.\d+$/.test(manifest.version) ||
    !manifest.description ||
    manifest.license !== PACKAGE_LICENSE ||
    manifest.extensions?.["com.openai"]?.requires_local_executor !== true
  )
    throw new Error("Invalid Swarm plugin metadata.");
}

/** Hold the listing text and icons to the plugin directory's limits. */
export function assertPluginListing(manifest) {
  const interfaceOwner = manifest.extensions["com.openai"];
  const presentation = interfaceOwner.interface;
  for (const [field, limit] of [
    ["displayName", 30],
    ["shortDescription", 30],
    ["longDescription", 4000],
    ["developerName", 80],
  ]) {
    if (
      typeof presentation[field] !== "string" ||
      !presentation[field].trim() ||
      presentation[field].length > limit
    )
      throw new Error(`Invalid plugin listing field: ${field}`);
  }
  if (
    !Array.isArray(presentation.defaultPrompt) ||
    presentation.defaultPrompt.length > 3 ||
    presentation.defaultPrompt.some(
      (value) => typeof value !== "string" || value.length > 128,
    )
  )
    throw new Error("Invalid plugin starter prompts.");
  for (const field of ["logo", "composerIcon"]) {
    if (presentation[field] !== "./assets/icon.svg")
      throw new Error(`Invalid plugin icon: ${field}`);
  }
  if (interfaceOwner.onboardingSkill !== "./skills/scan/SKILL.md")
    throw new Error("Invalid plugin onboarding skill.");
}
