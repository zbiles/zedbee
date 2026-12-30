import { hasOnlyFields } from "../../../shared/is-record.js";
import { LIMITS } from "../../../shared/settings/limits.js";
import { throwFirstRejection } from "../contract/protocol.js";
import { SHA256_HEX } from "../../../shared/sha256.js";
import { ServiceUnavailableError } from "../../../core/platform/service-unavailable.js";
import type { ServiceState, StateLease } from "./state.js";
import { stopProcessGroup } from "../../../core/checks/processes/process-group.js";

/** Independent OS witnesses, never socket closure, authorize source cleanup. */
export class ClientOwnership {
  private readonly events = new Set<Promise<void>>();
  private readonly leases = new Map<string, StateLease>();
  private readonly trees = new Map<
    string,
    { sessionId: string; stop(): Promise<void>; close(): void }
  >();
  constructor(
    private readonly state: Pick<ServiceState, "lease" | "removeLease">,
    private readonly acknowledge: (eventId: string) => Promise<unknown>,
    private readonly connected: () => boolean,
  ) {}
  private async releaseLease(id: string): Promise<void> {
    const lease = this.leases.get(id);
    if (!lease) throw new ServiceUnavailableError();
    while (!lease.acquire())
      await new Promise((resolve) =>
        setTimeout(resolve, LIMITS.processes.pollMs),
      );
    await lease.close();
    this.leases.delete(id);
    await this.state.removeLease(id);
  }
  async close(): Promise<void> {
    await Promise.allSettled([...this.events]);
    const sessions = new Set([
      ...this.leases.keys(),
      ...[...this.trees.values()].map(({ sessionId }) => sessionId),
    ]);
    const failures = await Promise.allSettled(
      [...sessions].map(async (id) => {
        const trees = [...this.trees].filter(
          ([, tree]) => tree.sessionId === id,
        );
        const stopped = await Promise.allSettled(
          trees.map(async ([key, tree]) => {
            await tree.stop();
            this.trees.delete(key);
          }),
        );
        throwFirstRejection(stopped);
        if (this.leases.has(id)) await this.releaseLease(id);
      }),
    );
    throwFirstRejection(failures);
  }
  accept(value: Record<string, unknown>): Promise<void> {
    const operation = this.acceptEvent(value);
    this.events.add(operation);
    void operation.then(
      () => this.events.delete(operation),
      () => this.events.delete(operation),
    );
    return operation;
  }
  private async acceptEvent(value: Record<string, unknown>): Promise<void> {
    if (
      typeof value.eventId !== "string" ||
      !SHA256_HEX.test(value.eventId) ||
      typeof value.sessionId !== "string" ||
      !SHA256_HEX.test(value.sessionId)
    )
      throw new ServiceUnavailableError();
    const id = value.sessionId;
    if (
      value.type === "io-acquire" &&
      hasOnlyFields(value, ["type", "eventId", "sessionId"])
    )
      await this.acquireLease(id);
    else if (
      value.type === "io-release" &&
      hasOnlyFields(value, ["type", "eventId", "sessionId"])
    ) {
      if ([...this.trees.values()].some((tree) => tree.sessionId === id))
        throw new ServiceUnavailableError();
      await this.releaseLease(id);
    } else if (
      value.type === "tree-acquire" &&
      hasOnlyFields(value, ["type", "eventId", "sessionId", "witness"])
    )
      await this.acquireTree(id, value.witness);
    else if (
      value.type === "tree-release" &&
      hasOnlyFields(value, ["type", "eventId", "sessionId", "witnessId"]) &&
      typeof value.witnessId === "string"
    )
      this.releaseTree(id, value.witnessId);
    else throw new ServiceUnavailableError();
    if (this.connected()) await this.acknowledge(value.eventId);
  }
  private async acquireLease(id: string): Promise<void> {
    if (this.leases.size >= 4 || this.leases.has(id))
      throw new ServiceUnavailableError();
    const lease = await this.state.lease(id, false);
    this.leases.set(id, lease);
  }
  private async acquireTree(id: string, witness: unknown): Promise<void> {
    if (
      !this.leases.has(id) ||
      this.trees.size >= 4 ||
      !hasOnlyFields(witness, ["id", "kind", "pgid", "jobName"]) ||
      typeof witness.id !== "string" ||
      !SHA256_HEX.test(witness.id) ||
      this.trees.has(witness.id)
    )
      throw new ServiceUnavailableError();
    if (
      witness.kind === "windows" &&
      process.platform === "win32" &&
      hasOnlyFields(witness, ["id", "kind", "jobName"]) &&
      witness.jobName === `Local\\zedbee-${witness.id}`
    ) {
      const owned = (
        await import("../../../core/platform/windows/pipe.js")
      ).openWindowsJobWitness(witness.jobName);
      this.trees.set(witness.id, { sessionId: id, ...owned });
    } else if (
      witness.kind === "posix" &&
      process.platform !== "win32" &&
      hasOnlyFields(witness, ["id", "kind", "pgid"]) &&
      Number.isSafeInteger(witness.pgid) &&
      (witness.pgid as number) > 0
    ) {
      const pgid = witness.pgid as number;
      this.trees.set(witness.id, {
        sessionId: id,
        stop: () => stopProcessGroup(pgid),
        close() {},
      });
    } else throw new ServiceUnavailableError();
  }
  private releaseTree(id: string, witnessId: string): void {
    const owned = this.trees.get(witnessId);
    if (!owned || owned.sessionId !== id) throw new ServiceUnavailableError();
    owned.close();
    this.trees.delete(witnessId);
  }
}
