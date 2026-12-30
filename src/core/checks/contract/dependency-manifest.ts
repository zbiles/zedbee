/** Private cache/worker metadata. Never include source bytes or absolute paths. */
export type DependencyProbe =
  | {
      readonly kind: "file";
      readonly path: string;
      readonly digest: string;
      readonly realPath: string;
    }
  | { readonly kind: "missing"; readonly path: string }
  | {
      readonly kind: "entry";
      readonly path: string;
      readonly identity: string;
      readonly entryType: "directory" | "denied";
    }
  | {
      readonly kind: "directory";
      readonly path: string;
      readonly identity: string;
      readonly names: readonly Readonly<{
        name: string;
        type: "file" | "directory" | "symlink" | "other";
      }>[];
    };

export interface DependencyInputManifest {
  readonly version: 1;
  readonly roots: string;
  readonly probes: readonly DependencyProbe[];
}
