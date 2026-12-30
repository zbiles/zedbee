export function smokeConsumerUpgrades(options: {
  root: string;
  version: string;
  scratch: string;
  archive?: string;
  cache?: string;
  run: (...args: any[]) => string;
}): readonly string[];
