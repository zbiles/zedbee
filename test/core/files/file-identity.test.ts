import { expect, it } from "vitest";
import {
  fileIdentity,
  hasIdentity,
} from "../../../src/core/files/file-identity.js";

it("recognizes the same file, and nothing else", () => {
  const original = fileIdentity({ dev: 1n, ino: 2n });
  expect(hasIdentity({ dev: 1n, ino: 2n }, original)).toBe(true);
  expect(hasIdentity({ dev: 1n, ino: 3n }, original)).toBe(false);
  expect(hasIdentity({ dev: 9n, ino: 2n }, original)).toBe(false);
});
