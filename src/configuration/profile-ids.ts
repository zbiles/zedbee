export const PROFILE_IDS = ["fast", "recommended", "thorough"] as const;

export type ProfileId = (typeof PROFILE_IDS)[number];
