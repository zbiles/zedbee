import { hasOnlyFields } from "../../../shared/is-record.js";
import { randomBytes } from "node:crypto";
import { type Socket, connect } from "node:net";
import { ServiceUnavailableError } from "../../../core/platform/service-unavailable.js";
import { LIMITS } from "../../../shared/settings/limits.js";
import { ServiceClient } from "./client-connection.js";
import { ByteBudget, proof, verifyProof } from "../contract/protocol.js";
import { SHA256_HEX } from "../../../shared/sha256.js";
import type { ServiceRecord, ServiceState } from "./state.js";
import { ServiceConnection, serviceEndpoint } from "./transport.js";

type HandshakePhase = "challenge" | "authenticated";

/** One mutual handshake; afterwards every message belongs to its client. */
class ClientHandshake {
  readonly connected: Promise<ServiceClient>;
  private readonly socket: Socket;
  private readonly peer: ServiceConnection;
  private readonly timer: NodeJS.Timeout;
  private readonly nonce = randomBytes(32).toString("hex");
  private awaiting: HandshakePhase = "challenge";
  private client: ServiceClient | undefined;
  private resolve!: (client: ServiceClient) => void;

  constructor(
    private readonly state: ServiceState,
    private readonly record: ServiceRecord,
  ) {
    this.socket = connect(serviceEndpoint(state, record.instance));
    this.timer = setTimeout(
      () => this.socket.destroy(),
      LIMITS.service.handshakeMs,
    );
    this.connected = new Promise((resolve, reject) => {
      this.resolve = resolve;
      this.socket.once("close", () => {
        clearTimeout(this.timer);
        if (!this.client) reject(new ServiceUnavailableError());
      });
    });
    this.peer = new ServiceConnection(this.socket, {
      input: new ByteBudget(LIMITS.service.bufferedBytes),
      output: new ByteBudget(LIMITS.service.bufferedBytes),
      receive: (value, release) => {
        try {
          if (this.client) deliver(this.client, value);
          else this.advance(value);
        } catch {
          this.socket.destroy();
        } finally {
          release();
        }
      },
    });
    this.socket.once("connect", () =>
      this.send({
        type: "hello",
        identity: record.identity,
        nonce: this.nonce,
      }),
    );
  }

  private send(message: object): void {
    void this.peer.send(message).catch(() => this.socket.destroy());
  }

  private advance(value: unknown): void {
    if (this.awaiting === "challenge") this.answerChallenge(value);
    else this.finish(value);
  }

  private answerChallenge(value: unknown): void {
    const { identity, secret } = this.record;
    if (
      !hasOnlyFields(value, ["type", "nonce", "proof"]) ||
      value.type !== "challenge" ||
      typeof value.nonce !== "string" ||
      !SHA256_HEX.test(value.nonce)
    )
      throw new ServiceUnavailableError();
    const challenge = {
      identity,
      clientNonce: this.nonce,
      serverNonce: value.nonce,
    };
    if (!verifyProof(value.proof, secret, { role: "server", ...challenge }))
      throw new ServiceUnavailableError();
    this.awaiting = "authenticated";
    this.send({
      type: "authenticate",
      proof: proof(secret, { role: "client", ...challenge }),
    });
  }

  private finish(value: unknown): void {
    if (!hasOnlyFields(value, ["type"]) || value.type !== "authenticated")
      throw new ServiceUnavailableError();
    clearTimeout(this.timer);
    this.peer.authenticated(true);
    this.client = new ServiceClient(this.peer, this.state);
    this.resolve(this.client);
  }
}

/** Ownership events carry a type; every other message answers a request. */
function deliver(client: ServiceClient, value: unknown): void {
  if (
    hasOnlyFields(value, [
      "type",
      "eventId",
      "sessionId",
      "witness",
      "witnessId",
    ]) &&
    typeof value.type === "string"
  )
    client.event(value);
  else client.receive(value);
}

export async function connectService(
  state: ServiceState,
  record: ServiceRecord,
): Promise<ServiceClient> {
  return new ClientHandshake(state, record).connected;
}
