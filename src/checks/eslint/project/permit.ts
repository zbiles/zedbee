export const PROJECT_ESLINT_PERMIT_BRAND: unique symbol = Symbol(
  "zedbee.projectEslintPermit",
);

export interface ProjectEslintPermit {
  readonly projectRoot: string;
  readonly [PROJECT_ESLINT_PERMIT_BRAND]: true;
}
