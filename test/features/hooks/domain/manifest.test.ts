import { describe, expect, it } from "vitest";
import { setManifestText } from "../../../../src/features/hooks/domain/manifest.js";

const add = (contents: string) =>
  setManifestText(contents, ["scripts", "prepare"], "go");

describe("setManifestText", () => {
  it("keeps tabs, short lists and a missing final newline", () => {
    expect(add('{\n\t"name": "x",\n\t"files": ["dist", "src"]\n}')).toBe(
      '{\n\t"name": "x",\n\t"files": ["dist", "src"],\n\t"scripts": {\n\t\t"prepare": "go"\n\t}\n}',
    );
  });

  it("keeps Windows line endings and four-space indentation", () => {
    expect(
      add(
        '{\r\n    "scripts": {\r\n        "test": "vitest"\r\n    }\r\n}\r\n',
      ),
    ).toBe(
      '{\r\n    "scripts": {\r\n        "test": "vitest",\r\n        "prepare": "go"\r\n    }\r\n}\r\n',
    );
  });

  it("replaces only the value that is already there", () => {
    expect(add('{"scripts":{"prepare":"old","test":"t"}}\n')).toBe(
      '{"scripts":{"prepare":"go","test":"t"}}\n',
    );
  });

  it("fills an empty scripts object", () => {
    expect(add('{\n  "scripts": {},\n  "private": true\n}\n')).toBe(
      '{\n  "scripts": {\n    "prepare": "go"\n  },\n  "private": true\n}\n',
    );
  });

  it("stays on one line where the file does", () => {
    expect(add('{\n  "scripts": { "test": "t" }\n}\n')).toBe(
      '{\n  "scripts": { "test": "t", "prepare": "go" }\n}\n',
    );
  });

  it.each(["{}", '{"name":"x"}\n'])("stays valid JSON from %j", (contents) => {
    expect(JSON.parse(add(contents))).toMatchObject({
      scripts: { prepare: "go" },
    });
  });
});
