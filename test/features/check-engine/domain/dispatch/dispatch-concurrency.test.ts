import { describe, expect, it } from "vitest";
import { dispatchChecks } from "../../../../../src/features/check-engine/domain/dispatch/dispatcher.js";
import {
  createConfig,
  createContext,
  completed,
  createAdapter,
  deferred,
} from "./dispatch-fixture.js";

describe("dispatchChecks", () => {
  it("bounds adapter production to four across expanded targets", async () => {
    let active = 0;
    let maximum = 0;
    const release = deferred();
    const targets = Array.from({ length: 5 }, (_, index) => ({
      id: `packages/${index}`,
      kind: "workspace" as const,
      relativeRoot: `packages/${index}`,
    }));
    const adapter = createAdapter(
      "lint",
      "lightweight",
      async () => {
        active += 1;
        maximum = Math.max(maximum, active);
        if (active === 2) release.resolve();
        await release.promise;
        active -= 1;
        return completed("lint");
      },
      targets,
    );

    await dispatchChecks(
      [adapter],
      createContext(createConfig({ lint: "error" })),
    );

    expect(maximum).toBe(4);
  });

  it("never invokes queued adapters after cancellation", async () => {
    const controller = new AbortController();
    const context = {
      ...createContext(createConfig({ lint: "error" })),
      signal: controller.signal,
    };
    controller.abort();
    let called = false;
    const adapter = createAdapter("lint", "project-analysis", async () => {
      called = true;
      return completed("lint");
    });
    await dispatchChecks([adapter], context);
    expect(called).toBe(false);
  });

  it("feeds four workers without unbounded lightweight submission", async () => {
    let active = 0;
    let maximum = 0;
    const release = deferred();
    const adapters = Array.from({ length: 5 }, (_, index) =>
      createAdapter(`light-${index}`, "lightweight", async () => {
        active += 1;
        maximum = Math.max(maximum, active);
        if (active === 4) {
          release.resolve();
        }
        await release.promise;
        active -= 1;
        return completed(`light-${index}`);
      }),
    );

    await dispatchChecks(
      adapters,
      createContext(
        createConfig(
          Object.fromEntries(adapters.map((adapter) => [adapter.id, "error"])),
        ),
      ),
    );

    expect(maximum).toBe(4);
  });

  it.each(["project-analysis", "network"] as const)(
    "leaves %s worker scheduling to the executor within four bounded producers",
    async (executionClass) => {
      let active = 0;
      let maximum = 0;
      const release = deferred();
      const adapters = [0, 1].map((index) =>
        createAdapter(
          `${executionClass}-${index}`,
          executionClass,
          async () => {
            active += 1;
            maximum = Math.max(maximum, active);
            if (active === 4) release.resolve();
            await release.promise;
            active -= 1;
            return completed(`${executionClass}-${index}`);
          },
          [
            { id: "packages/0", kind: "workspace", relativeRoot: "packages/0" },
            { id: "packages/1", kind: "workspace", relativeRoot: "packages/1" },
          ],
        ),
      );

      await dispatchChecks(
        adapters,
        createContext(
          createConfig(
            Object.fromEntries(
              adapters.map((adapter) => [adapter.id, "error"]),
            ),
          ),
        ),
      );

      expect(maximum).toBe(4);
    },
  );
});
