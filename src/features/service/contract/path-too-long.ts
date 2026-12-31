import { ServiceUnavailableError } from "../../../core/platform/service-unavailable.js";

/** The temporary folder's path leaves no room for the service's socket. */
export class ServicePathTooLongError extends ServiceUnavailableError {}
