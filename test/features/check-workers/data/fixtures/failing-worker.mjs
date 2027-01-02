/** Answers every job with the failure its request asks for. */
process.on("message", ({ type, sessionId, jobId, request }) => {
  if (type === "release") {
    process.send({ version: 1, type: "released", sessionId, retire: false });
    return;
  }
  if (type !== "job") return;
  const identity = { version: 1, sessionId, jobId };
  const response = {
    version: 1,
    ok: false,
    ...JSON.parse(request.input.source),
  };
  process.send({ ...identity, type: "result", response }, () =>
    process.send({ ...identity, type: "ready" }),
  );
});
