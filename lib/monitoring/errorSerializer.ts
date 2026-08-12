import type { SerializedError } from "./types";

/**
 * Turn an unknown thrown value into a JSON-serializable structure so full
 * error details (including stack and cause) can be persisted to cron_runs.
 */
export function serializeError(error: unknown): SerializedError {
  if (error instanceof Error) {
    return {
      name: error.name,
      message: error.message,
      stack: error.stack,
      cause:
        error.cause instanceof Error ? serializeError(error.cause) : error.cause,
    };
  }

  return {
    name: "UnknownError",
    message: typeof error === "string" ? error : String(error),
  };
}

/** Short single-line message for logs, responses, and error_message. */
export function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return typeof error === "string" ? error : String(error);
}
