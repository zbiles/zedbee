export function invalidPatch(): never {
  throw new Error("Git returned invalid diff output.");
}
