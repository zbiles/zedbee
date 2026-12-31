export class ServiceUnavailableError extends Error {
  readonly code = "ANALYZER_SERVICE_UNAVAILABLE";
  constructor(options?: ErrorOptions) {
    super("The private analyzer service is unavailable.", options);
  }
}
