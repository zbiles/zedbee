import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  exchange,
  type ServerConnectionState,
} from "../../../../src/features/service/domain/server-connection-state.js";
import { LIMITS } from "../../../../src/shared/settings/limits.js";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

function connection(send: () => Promise<void>) {
  const destroy = vi.fn();
  const state: Pick<ServerConnectionState, "exchanges"> & {
    socket: object;
    host: object;
    peer: object;
  } = {
    socket: { destroyed: false },
    host: { stopping: false },
    peer: { send, destroy },
    exchanges: new Map(),
  };
  return { state: state as unknown as ServerConnectionState, destroy };
}

it.each([
  ["never answers", () => Promise.resolve()],
  ["reads nothing", () => new Promise<void>(() => {})],
])("disconnects a client that %s", async (_behavior, send) => {
  const { state, destroy } = connection(send);
  const waiting = expect(exchange(state, "tree-release", {})).rejects.toThrow(
    /service/iu,
  );

  await vi.advanceTimersByTimeAsync(LIMITS.service.acknowledgementMs);

  await waiting;
  expect(destroy).toHaveBeenCalledOnce();
  expect(state.exchanges.size).toBe(0);
});

it("leaves a client connected once it has answered", async () => {
  const { state, destroy } = connection(() => Promise.resolve());
  const confirmed = exchange(state, "tree-release", {});
  for (const waiting of state.exchanges.values()) waiting.resolve();
  await confirmed;

  await vi.advanceTimersByTimeAsync(LIMITS.service.acknowledgementMs);

  expect(destroy).not.toHaveBeenCalled();
});
