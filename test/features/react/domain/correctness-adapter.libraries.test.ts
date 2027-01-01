import { describe, expect, it } from "vitest";
import { reactCorrectnessAdapter } from "../../../../src/features/react/domain/correctness-adapter.js";
import { reactContext } from "./correctness-adapter-fixture.js";

async function reportedRules(
  stagedSource: string,
  options: Omit<
    NonNullable<Parameters<typeof reactContext>[1]>,
    "stagedSource"
  > = {},
): Promise<readonly string[]> {
  const { run } = await reactContext("react", { stagedSource, ...options });
  const { targetObservations } = await reactCorrectnessAdapter.collect(run);
  return targetObservations.map(({ rule }) => rule);
}

const PLAIN = {
  filePath: "src/app.jsx",
  cleanSource: "export const App = () => <main />;\n",
};
const UNTYPED = "export const App = ({ name }) => <p>{name}</p>;\n";
const MESH =
  "export const Box = () => <mesh position={[0, 1, 0]} castShadow />;\n";

describe("React correctness advice", () => {
  it("does not ask for propTypes that React 19 ignores", async () => {
    await expect(reportedRules(UNTYPED, PLAIN)).resolves.toEqual([]);
  });

  it("still asks for propTypes before React 19", async () => {
    await expect(
      reportedRules(UNTYPED, { ...PLAIN, dependencies: { react: "18.3.1" } }),
    ).resolves.toEqual(["react/prop-types"]);
  });

  it("keeps propTypes checks a project asks for", async () => {
    await expect(
      reportedRules(UNTYPED, {
        ...PLAIN,
        rules: { "react/prop-types": "error" },
      }),
    ).resolves.toEqual(["react/prop-types"]);
  });

  it("accepts props that styling libraries add", async () => {
    const source =
      'export const App = () => <div tw="flex" css={{ top: 0 }}><style jsx global>{"p {}"}</style></div>;\n';
    await expect(reportedRules(source)).resolves.toEqual([]);
  });

  it("still reports props React does not know", async () => {
    const source = 'export const App = () => <div class="a" />;\n';
    await expect(reportedRules(source)).resolves.toEqual([
      "react/no-unknown-property",
    ]);
  });

  it("accepts elements of a library with its own tags", async () => {
    await expect(
      reportedRules(MESH, { dependencies: { "@react-three/fiber": "9.0.0" } }),
    ).resolves.toEqual([]);
    await expect(reportedRules(MESH)).resolves.toEqual([
      "react/no-unknown-property",
      "react/no-unknown-property",
    ]);
  });
});
