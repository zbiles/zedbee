export class ServiceUnavailableError extends Error {
  readonly code = "ANALYZER_SERVICE_UNAVAILABLE";
  constructor() {
    super("The private analyzer service is unavailable.");
  }
}
