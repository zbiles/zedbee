import { expect, it, onTestFinished } from "vitest";
import { Invocation } from "../../src/app/invocation.js";

function listen() {
  const before = new Set(process.listeners("SIGHUP"));
  onTestFinished(() => {
    for (const listener of process.listeners("SIGHUP"))
      if (!before.has(listener)) process.off("SIGHUP", listener);
  });
  const invocation = new Invocation();
  const stopListening = invocation.listenForInterrupts();
  const added = () => process.listenerCount("SIGHUP") - before.size;
  return { invocation, stopListening, added };
}

it("still handles a closing terminal's next signal after the command ends", () => {
  const { invocation, stopListening, added } = listen();
  process.emit("SIGHUP", "SIGHUP");
  stopListening();
  expect(added()).toBe(1);
  expect(invocation.finalExitCode).toBe(129);
});

it("stops listening after a command that was not interrupted", () => {
  const { stopListening, added } = listen();
  expect(added()).toBe(1);
  stopListening();
  expect(added()).toBe(0);
});
