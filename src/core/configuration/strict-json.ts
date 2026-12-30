import { compareCodeUnits } from "../../shared/compare.js";

export function isUnsafeJsonKey(key: string): boolean {
  return key === "__proto__" || key === "prototype" || key === "constructor";
}

/** Copies plain JSON data and refuses anything JSON could not have produced. */
class StrictJsonCopier {
  constructor(
    private readonly ancestors: Set<object>,
    private readonly invalid: () => Error,
    private readonly immutable: boolean,
  ) {}

  copy(value: unknown): unknown {
    if (value === null || typeof value === "boolean") return value;
    if (typeof value === "string") return value;
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value !== "object") throw this.invalid();
    if (this.ancestors.has(value)) throw this.invalid();
    this.ancestors.add(value);
    try {
      const copied = Array.isArray(value)
        ? this.copyArray(value)
        : this.copyObject(value);
      return this.immutable ? Object.freeze(copied) : copied;
    } finally {
      this.ancestors.delete(value);
    }
  }

  private copyArray(value: readonly unknown[]): unknown[] {
    if (Object.getPrototypeOf(value) !== Array.prototype) throw this.invalid();
    const keys = Reflect.ownKeys(value);
    const isElementKey = (key: string | symbol): boolean =>
      typeof key === "string" &&
      (key === "length" ||
        (/^(?:0|[1-9][0-9]*)$/u.test(key) && Number(key) < value.length));
    if (keys.length !== value.length + 1 || !keys.every(isElementKey))
      throw this.invalid();
    return Array.from({ length: value.length }, (_, index) =>
      this.copyProperty(value, String(index)),
    );
  }

  private copyObject(value: object): object {
    const prototype: unknown = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null)
      throw this.invalid();
    const keys = Reflect.ownKeys(value);
    if (this.immutable)
      keys.sort((left, right) => compareCodeUnits(String(left), String(right)));
    return Object.fromEntries(
      keys.map((key) => {
        if (typeof key !== "string" || isUnsafeJsonKey(key))
          throw this.invalid();
        return [key, this.copyProperty(value, key)];
      }),
    );
  }

  /** Reads through the descriptor so that a getter never runs. */
  private copyProperty(owner: object, key: string): unknown {
    const descriptor = Object.getOwnPropertyDescriptor(owner, key);
    if (descriptor?.enumerable !== true || !("value" in descriptor))
      throw this.invalid();
    return this.copy(descriptor.value);
  }
}

export function copyStrictJson(
  value: unknown,
  ancestors: Set<object>,
  invalid: () => Error,
  immutable: boolean,
): unknown {
  return new StrictJsonCopier(ancestors, invalid, immutable).copy(value);
}
