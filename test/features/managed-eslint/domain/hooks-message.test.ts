import { describe, expect, it } from "vitest";
import { hooksMessageTemplate } from "../../../../src/features/managed-eslint/domain/hooks-message.js";

describe("hooksMessageTemplate", () => {
  it.each([
    [
      'React Hook "useState" is called conditionally. React Hooks must be called in the exact same order in every component render.',
      'React Hook "[source]" is called conditionally. React Hooks must be called in the exact same order in every component render.',
    ],
    [
      'React Hook "useState" is called in function "list" that is neither a React function component nor a custom React Hook function. React component names must start with an uppercase letter. React Hook names must start with the word "use".',
      'React Hook "[source]" is called in function "[source]" that is neither a React function component nor a custom React Hook function. React component names must start with an uppercase letter. React Hook names must start with the word "use".',
    ],
    [
      "React Hook React.useEffect has missing dependencies: 'list' and 'user?.name'. Either include them or remove the dependency array.",
      "React Hook [source] has missing dependencies: '[source]' and '[source]'. Either include them or remove the dependency array.",
    ],
    [
      "React Hook useEffect has a missing dependency: 'n'. Either include it or remove the dependency array. You can also do a functional update 'setN(n => ...)' if you only need 'n' in the 'setN' call.",
      "React Hook [source] has a missing dependency: '[source]'. Either include it or remove the dependency array. You can also do a functional update '[source]' if you only need '[source]' in the '[source]' call.",
    ],
    [
      "React Hook useMemo has an unnecessary dependency: 'ref.current'. Either exclude it or remove the dependency array. Mutable values like 'ref.current' aren't valid dependencies because mutating them doesn't re-render the component.",
      "React Hook [source] has an unnecessary dependency: '[source]'. Either exclude it or remove the dependency array. Mutable values like '[source]' aren't valid dependencies because mutating them doesn't re-render the component.",
    ],
    [
      "The 'options' object makes the dependencies of useEffect Hook (at line 9) change on every render. Move it inside the useEffect callback.",
      "The '[source]' object makes the dependencies of [source] Hook (at line 9) change on every render. Move it inside the [source] callback.",
    ],
  ])("leaves only names out of %s", (message, sentence) => {
    expect(hooksMessageTemplate(message)).toBe(sentence);
  });

  it.each([
    "The 'hunter2' literal is not a valid dependency because it never changes. You can safely remove it.",
    "React Hook useEffect has a missing dependency: 'call(\"hunter2\")'. Either include it or remove the dependency array.",
    "React Hook useEffect contains a call to 'setN'. To fix this, pass [secret] as a second argument to the useEffect Hook.",
    "React Hook useEffect has a list: [secret].",
    "Anything else about useEffect.",
  ])("gives nothing for %s", (message) => {
    expect(hooksMessageTemplate(message)).toBeUndefined();
  });
});
