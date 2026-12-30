import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

export type FixtureName = "small" | "monorepo";

/** Write one side of the comparison; the value makes the sides differ. */
export async function writeFixture(
  root: string,
  fixture: FixtureName,
  value: number,
): Promise<void> {
  const workspaces =
    fixture === "small"
      ? ["."]
      : [
          ".",
          ...Array.from(
            { length: 12 },
            (_, index) => `packages/package-${index}`,
          ),
        ];
  await writeFile(
    join(root, "package.json"),
    `${JSON.stringify({ name: `${fixture}-fixture`, private: true, dependencies: { react: "19.2.0", "react-dom": "19.2.0" }, ...(fixture === "small" ? {} : { workspaces: ["packages/*"] }) })}\n`,
  );
  await writeFile(
    join(root, "package-lock.json"),
    `${JSON.stringify({ name: `${fixture}-fixture`, lockfileVersion: 3, packages: {} })}\n`,
  );
  for (const workspace of workspaces) {
    const directory = workspace === "." ? root : join(root, workspace);
    await mkdir(join(directory, "src"), { recursive: true });
    if (workspace !== ".") {
      await writeFile(
        join(directory, "package.json"),
        `${JSON.stringify({ name: workspace.replace("/", "-") })}\n`,
      );
    }
    await writeFile(
      join(directory, "tsconfig.json"),
      `${JSON.stringify({ compilerOptions: { strict: true, jsx: "react-jsx", noEmit: true }, include: ["src"] })}\n`,
    );
    await writeFile(
      join(directory, "src", "value.ts"),
      `export const value = ${value};\nexport function parse(input: string) { return JSON.parse(input); }\n`,
    );
    if (workspace === ".") {
      await writeFile(
        join(directory, "src", "view.tsx"),
        'export const View = () => <button type="button">Ready</button>;\n',
      );
    }
  }
}
