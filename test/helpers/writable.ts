/** A fixture that a test may adjust before handing it over. */
export type Writable<T> = { -readonly [Key in keyof T]: T[Key] };
