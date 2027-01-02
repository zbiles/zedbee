import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";

/** Notes that it was asked to stop, which a forced kill would not allow. */
const TIDY_CHILD = `
  process.on("SIGTERM", () => {
    require("node:fs").writeFileSync(process.argv[1], "tidy");
    process.exit();
  });
  setInterval(() => {}, 1000);
  process.send("ready");
`;

/** Starts a child, then never returns to the event loop. */
process.on("message", (message) => {
  const { path, tidied } = JSON.parse(message.request.input.source);
  const child = spawn(process.execPath, ["-e", TIDY_CHILD, tidied], {
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  child.once("message", () => {
    writeFileSync(path, String(process.pid));
    for (;;) Date.now();
  });
});
