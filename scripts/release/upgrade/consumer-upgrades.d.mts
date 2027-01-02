export function smokeConsumerUpgrade(options: {
  root: string;
  version: string;
  previous: string;
  scratch: string;
  archive?: string;
  cache?: string;
  run: (...args: any[]) => string;
}): void;
