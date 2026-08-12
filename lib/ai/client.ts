const GROQ_CHAT_COMPLETIONS_ENDPOINT =
  "https://api.groq.com/openai/v1/chat/completions";
const GEMINI_OPENAI_COMPAT_ENDPOINT =
  "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";
const OPENROUTER_CHAT_COMPLETIONS_ENDPOINT =
  "https://openrouter.ai/api/v1/chat/completions";

// Groq deprecated llama-3.3-70b-versatile in June 2026. Do not substitute it.
export const GROQ_MODEL = "openai/gpt-oss-120b";

// Google AI Studio free tier. Override via GEMINI_MODEL when model names change.
const GEMINI_MODEL = "gemini-2.5-flash";
// OpenRouter ":free" models cost nothing and only need a free API key.
const OPENROUTER_MODEL = "meta-llama/llama-3.3-70b-instruct:free";

const REQUEST_TIMEOUT_MS = 30_000;
const MAX_ATTEMPTS = 3;
const INITIAL_BACKOFF_MS = 500;
const MAX_RETRY_DELAY_MS = 30_000;

export type LLMErrorKind =
  | "rate_limit"
  | "timeout"
  | "authentication"
  | "transient"
  | "invalid_response"
  | "api_error"
  | "configuration";

export interface LLMErrorOptions {
  kind: LLMErrorKind;
  message: string;
  status?: number;
  code?: string;
  attempts?: number;
  retryable?: boolean;
  retryAfterMs?: number;
  cause?: unknown;
}

/** Structured failure that callers can narrow with `error.kind`. */
export class LLMError extends Error {
  readonly kind: LLMErrorKind;
  readonly status?: number;
  readonly code?: string;
  readonly attempts: number;
  readonly retryable: boolean;
  readonly retryAfterMs?: number;
  readonly originalCause?: unknown;

  constructor(options: LLMErrorOptions) {
    super(options.message);
    this.name = "LLMError";
    this.kind = options.kind;
    this.status = options.status;
    this.code = options.code;
    this.attempts = options.attempts ?? 1;
    this.retryable = options.retryable ?? false;
    this.retryAfterMs = options.retryAfterMs;
    this.originalCause = options.cause;
  }
}

type ProviderName = "groq" | "gemini" | "openrouter";

interface ProviderConfig {
  name: ProviderName;
  displayName: string;
  endpoint: string;
  apiKeyEnvVar: string;
  modelEnvVar: string;
  defaultModel: string;
}

/**
 * Fallback order matters: Groq is primary; Gemini and OpenRouter are
 * free-tier backups used only when the primary exhausts its retries.
 */
const PROVIDERS: ProviderConfig[] = [
  {
    name: "groq",
    displayName: "Groq",
    endpoint: GROQ_CHAT_COMPLETIONS_ENDPOINT,
    apiKeyEnvVar: "GROQ_API_KEY",
    modelEnvVar: "GROQ_MODEL",
    defaultModel: GROQ_MODEL,
  },
  {
    name: "gemini",
    displayName: "Gemini",
    endpoint: GEMINI_OPENAI_COMPAT_ENDPOINT,
    apiKeyEnvVar: "GEMINI_API_KEY",
    modelEnvVar: "GEMINI_MODEL",
    defaultModel: GEMINI_MODEL,
  },
  {
    name: "openrouter",
    displayName: "OpenRouter",
    endpoint: OPENROUTER_CHAT_COMPLETIONS_ENDPOINT,
    apiKeyEnvVar: "OPENROUTER_API_KEY",
    modelEnvVar: "OPENROUTER_MODEL",
    defaultModel: OPENROUTER_MODEL,
  },
];

// OpenAI-compatible error payload shape shared by all three providers.
interface OpenAICompatErrorPayload {
  error?: {
    message?: unknown;
    type?: unknown;
    code?: unknown;
  };
}

interface OpenAICompatChatCompletion {
  choices?: Array<{
    message?: {
      content?: unknown;
    };
  }>;
}

const sleep = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function retryAfterMilliseconds(header: string | null): number | undefined {
  if (!header) {
    return undefined;
  }

  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.ceil(seconds * 1_000);
  }

  const date = Date.parse(header);
  if (!Number.isNaN(date)) {
    return Math.max(0, date - Date.now());
  }

  return undefined;
}

async function apiErrorFromResponse(
  response: Response,
  providerDisplayName: string,
): Promise<LLMError> {
  let payload: OpenAICompatErrorPayload | undefined;

  try {
    payload = (await response.json()) as OpenAICompatErrorPayload;
  } catch {
    // The status and status text still provide a useful structured failure.
  }

  const message =
    asString(payload?.error?.message) ??
    `${providerDisplayName} returned HTTP ${response.status} ${response.statusText}`.trim();
  const code = asString(payload?.error?.code) ?? asString(payload?.error?.type);
  const retryAfterMs = retryAfterMilliseconds(
    response.headers.get("retry-after"),
  );

  if (response.status === 429) {
    return new LLMError({
      kind: "rate_limit",
      message,
      status: response.status,
      code,
      retryable: true,
      retryAfterMs,
    });
  }

  if (response.status === 401 || response.status === 403) {
    return new LLMError({
      kind: "authentication",
      message,
      status: response.status,
      code,
    });
  }

  if (response.status === 408 || response.status >= 500) {
    return new LLMError({
      kind: "transient",
      message,
      status: response.status,
      code,
      retryable: true,
      retryAfterMs,
    });
  }

  return new LLMError({
    kind: "api_error",
    message,
    status: response.status,
    code,
  });
}

function normalizeRequestError(
  error: unknown,
  providerDisplayName: string,
): LLMError {
  if (error instanceof LLMError) {
    return error;
  }

  if (error instanceof Error && error.name === "AbortError") {
    return new LLMError({
      kind: "timeout",
      message: `${providerDisplayName} request exceeded the ${REQUEST_TIMEOUT_MS}ms timeout`,
      retryable: true,
      cause: error,
    });
  }

  return new LLMError({
    kind: "transient",
    message:
      error instanceof Error
        ? `${providerDisplayName} network request failed: ${error.message}`
        : `${providerDisplayName} network request failed: ${String(error)}`,
    retryable: true,
    cause: error,
  });
}

function withAttemptCount(error: LLMError, attempts: number): LLMError {
  return new LLMError({
    kind: error.kind,
    message: error.message,
    status: error.status,
    code: error.code,
    attempts,
    retryable: error.retryable,
    retryAfterMs: error.retryAfterMs,
    cause: error.originalCause,
  });
}

function retryDelay(error: LLMError, attempt: number): number {
  const exponentialDelay = INITIAL_BACKOFF_MS * 2 ** (attempt - 1);
  return Math.min(
    Math.max(exponentialDelay, error.retryAfterMs ?? 0),
    MAX_RETRY_DELAY_MS,
  );
}

async function requestCompletion(
  provider: ProviderConfig,
  apiKey: string,
  model: string,
  prompt: string,
  systemPrompt: string,
): Promise<string> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch(provider.endpoint, {
      method: "POST",
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: prompt },
        ],
        // Bound the reserved completion budget so free-tier TPM calculations do
        // not reject otherwise small prompts before generation starts.
        max_tokens: 2_000,
      }),
      cache: "no-store",
      signal: controller.signal,
    });

    if (!response.ok) {
      throw await apiErrorFromResponse(response, provider.displayName);
    }

    let payload: OpenAICompatChatCompletion;
    try {
      payload = (await response.json()) as OpenAICompatChatCompletion;
    } catch (error) {
      throw new LLMError({
        kind: "invalid_response",
        message: `${provider.displayName} returned a non-JSON success response`,
        cause: error,
      });
    }

    const content = payload.choices?.[0]?.message?.content;
    if (typeof content !== "string" || content.trim().length === 0) {
      throw new LLMError({
        kind: "invalid_response",
        message: `${provider.displayName} response did not contain completion text`,
      });
    }

    return content;
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Run one provider with its own retry budget.
 *
 * Returns `null` when the provider's API key is not configured (caller skips
 * it), the completion string on success, or throws the final `LLMError` once
 * retries are exhausted — the caller then falls through to the next provider.
 */
async function callProvider(
  provider: ProviderConfig,
  prompt: string,
  systemPrompt: string,
): Promise<{ content: string; attempts: number } | null> {
  const apiKey = process.env[provider.apiKeyEnvVar]?.trim();
  if (!apiKey) {
    console.warn(`[llm] provider=${provider.name} skipped: ${provider.apiKeyEnvVar} not configured`);
    return null;
  }

  const model = process.env[provider.modelEnvVar]?.trim() || provider.defaultModel;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    try {
      const content = await requestCompletion(
        provider,
        apiKey,
        model,
        prompt,
        systemPrompt,
      );
      return { content, attempts: attempt };
    } catch (error) {
      const structuredError = normalizeRequestError(error, provider.displayName);

      if (
        !structuredError.retryable ||
        attempt === MAX_ATTEMPTS ||
        (structuredError.retryAfterMs ?? 0) > MAX_RETRY_DELAY_MS
      ) {
        throw withAttemptCount(structuredError, attempt);
      }

      await sleep(retryDelay(structuredError, attempt));
    }
  }

  throw new LLMError({
    kind: "transient",
    message: `${provider.displayName} request exhausted its retry budget`,
    attempts: MAX_ATTEMPTS,
  });
}

/**
 * Calls an LLM through a provider fallback chain: Groq (primary), then
 * Gemini free tier, then OpenRouter free models.
 *
 * Each provider is retried (transient/timeout/rate-limit errors, exponential
 * backoff, max 3 attempts) before falling through to the next. A provider
 * with no API key configured is skipped. Once a provider fails — whether its
 * retries are exhausted or it hits a non-retryable error (bad key, malformed
 * response) — the next provider is tried. Only when every provider fails is
 * a single `LLMError` thrown, so callers keep one error path.
 *
 * Requires server-only env vars: `GROQ_API_KEY`, and optionally
 * `GEMINI_API_KEY` and `OPENROUTER_API_KEY` for fallback tiers. Models can be
 * overridden per provider via `GROQ_MODEL`, `GEMINI_MODEL`, `OPENROUTER_MODEL`.
 *
 * Logs which provider actually served each request (`[llm] served
 * provider=...`) so fallback frequency can be monitored.
 */
export async function callLLM(
  prompt: string,
  systemPrompt: string,
): Promise<string> {
  if (!prompt.trim()) {
    throw new LLMError({
      kind: "configuration",
      message: "LLM prompt must not be empty",
      attempts: 0,
    });
  }

  const failures: string[] = [];
  let lastError: LLMError | undefined;

  for (let index = 0; index < PROVIDERS.length; index += 1) {
    const provider = PROVIDERS[index];

    try {
      const result = await callProvider(provider, prompt, systemPrompt);
      if (!result) {
        continue; // API key missing; already logged as skipped.
      }

      const fallbackNote = index === 0 ? "" : " (fallback)";
      console.info(
        `[llm] served provider=${provider.name} model=${process.env[provider.modelEnvVar]?.trim() || provider.defaultModel} attempts=${result.attempts}${fallbackNote}`,
      );
      return result.content;
    } catch (error) {
      const structuredError =
        error instanceof LLMError
          ? error
          : normalizeRequestError(error, provider.displayName);
      failures.push(`${provider.name}(${structuredError.kind})`);
      lastError = structuredError;
      console.warn(
        `[llm] provider=${provider.name} failed kind=${structuredError.kind} attempts=${structuredError.attempts}` +
          (index < PROVIDERS.length - 1
            ? ` -> falling back to ${PROVIDERS[index + 1].name}`
            : " -> no providers left"),
      );
    }
  }

  if (failures.length === 0) {
    const missingKeys = PROVIDERS.map((p) => p.apiKeyEnvVar).join(", ");
    throw new LLMError({
      kind: "configuration",
      message: `No LLM provider configured: set ${missingKeys}`,
      attempts: 0,
    });
  }

  throw new LLMError({
    kind: lastError?.kind ?? "transient",
    message:
      `All LLM providers failed (${failures.join(", ")}). ` +
      `Last error: ${lastError?.message ?? "unknown"}`,
    status: lastError?.status,
    code: lastError?.code,
    attempts: lastError?.attempts,
    retryable: false,
    cause: lastError?.originalCause,
  });
}
