import {
  getApiKey,
  getConfig,
  MAX_PROMPT_CHARS,
  MIN_REQUEST_INTERVAL_MS,
  REQUEST_TIMEOUT_MS,
} from "./config.js";

// FIFO rate limiter so multi-agent requests stay safely below 2 req/s per email
let rateLimitChain = Promise.resolve();
let lastDispatchAt = 0;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function scheduleRateLimited(fn) {
  const next = rateLimitChain.then(async () => {
    const now = Date.now();
    const waitMs = Math.max(0, lastDispatchAt + MIN_REQUEST_INTERVAL_MS - now);
    if (waitMs > 0) {
      await sleep(waitMs);
    }
    lastDispatchAt = Date.now();
    return fn();
  });
  rateLimitChain = next.catch(() => {});
  return next;
}

export class EspressoApiError extends Error {
  constructor(message, { status, code, param, type, retryAfter, rawBody } = {}) {
    super(message);
    this.name = "EspressoApiError";
    this.status = status;
    this.code = code;
    this.param = param;
    this.type = type;
    this.retryAfter = retryAfter;
    this.rawBody = rawBody;
  }
}

function buildAuthHeaders() {
  const apiKey = getApiKey();
  if (!apiKey) {
    throw new EspressoApiError(
      "ESPRESSO_API_KEY is not configured. Add it to .env, export it in your shell, or enter it in the top bar.",
      { status: 401, code: "missing_local_api_key" }
    );
  }
  return {
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json",
  };
}

export async function verifyKey() {
  const { baseUrl } = getConfig();
  const headers = buildAuthHeaders();
  const startedAt = Date.now();

  const response = await fetch(`${baseUrl}/models`, {
    method: "GET",
    headers: { Authorization: headers.Authorization },
    signal: AbortSignal.timeout(30_000),
  });

  const text = await response.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = { raw: text };
  }

  return {
    ok: response.ok,
    status: response.status,
    latencyMs: Date.now() - startedAt,
    body,
  };
}

/**
 * Build OpenAI-compatible payload for Espresso API (2D SVG only — never requests realistic photo).
 * Enforces live API limit: at most 1 reference image per request.
 */
export function buildEspressoPayload({
  prompt,
  images = [],
}) {
  if (images.length > 1) {
    throw new EspressoApiError(
      `Espresso API allows at most 1 reference image per request (received ${images.length}). Combine images into a single reference board first.`,
      { status: 400, code: "too_many_reference_images", param: "messages[0].content" }
    );
  }

  const { model } = getConfig();
  const trimmedPrompt = String(prompt || "").trim().slice(0, MAX_PROMPT_CHARS);

  let userContent = trimmedPrompt;
  if (images.length === 1) {
    userContent = [
      { type: "text", text: trimmedPrompt },
      { type: "image_url", image_url: { url: images[0].dataUri } },
    ];
  }

  // Strictly pure 2D SVG output: photo is intentionally omitted (false)
  return {
    model,
    messages: [{ role: "user", content: userContent }],
  };
}

export function summarizePayloadForLog(payload) {
  const userMsg = payload.messages?.[0];
  let contentSummary;
  if (typeof userMsg?.content === "string") {
    contentSummary = {
      type: "text",
      charLength: userMsg.content.length,
      preview: userMsg.content.slice(0, 260) + (userMsg.content.length > 260 ? "..." : ""),
    };
  } else if (Array.isArray(userMsg?.content)) {
    contentSummary = userMsg.content.map((part) => {
      if (part.type === "text") {
        return {
          type: "text",
          charLength: part.text.length,
          preview: part.text.slice(0, 240) + (part.text.length > 240 ? "..." : ""),
        };
      }
      const url = part.image_url?.url || "";
      return {
        type: part.type,
        dataUriBytes: url.length,
        prefix: url.slice(0, 32) + "...",
      };
    });
  }

  return {
    model: payload.model,
    photo: false,
    content: contentSummary,
  };
}

/**
 * Call POST /chat/completions with 300s timeout, zero automatic retries, and rate limiting.
 * Pure 2D SVG only (no realistic photo generation).
 */
export async function callEspresso({ prompt, images = [] }) {
  const { baseUrl } = getConfig();
  const headers = buildAuthHeaders();
  const payload = buildEspressoPayload({ prompt, images });

  return scheduleRateLimited(async () => {
    const startedAt = Date.now();
    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    const latencyMs = Date.now() - startedAt;
    const rawText = await response.text();
    let body = null;
    try {
      body = JSON.parse(rawText);
    } catch {
      body = { raw: rawText };
    }

    if (!response.ok) {
      const err = body?.error || {};
      throw new EspressoApiError(
        err.message || `Espresso API returned HTTP ${response.status}`,
        {
          status: response.status,
          code: err.code || "http_error",
          param: err.param || null,
          type: err.type || null,
          retryAfter: response.headers.get("retry-after"),
          rawBody: body,
        }
      );
    }

    const svg = body?.choices?.[0]?.message?.content || "";

    return {
      status: response.status,
      latencyMs,
      id: body?.id || null,
      model: body?.model || payload.model,
      svg,
      payloadSummary: summarizePayloadForLog(payload),
    };
  });
}
