import { getVisionKey } from "./config.js";

const VISION_SYSTEM_INSTRUCTIONS = `You are a 2D animation ink-and-paint supervisor working in a multi-agent pipeline (Google Gemini Vision -> F13 Espresso 2D Vector).
You are given a character COLOR REFERENCE sheet, a rough LINEART frame to color, and optionally character STYLE GUIDES.
Your job is to describe precisely what is happening in the LINEART scene and every small visual detail that MUST be preserved and colored accurately as flat 2D vector art.

Pay special attention to:
- Exact poses, character placement (left/right/center), and interactions
- Facial details models frequently drop: eye shapes, iris colors, pupil shapes (e.g. triangular, slit, round), face paint/markings, eyebrows, ears, earrings, fangs/expressions, exact hair color (e.g. jet-black vs brown)
- Small props and held objects (e.g. a green ribbed cocoa pod, fruit, tools, hat, cuffs, sandals)
- Exact flat 2D costume colors mapped from the COLOR REFERENCE sheet onto each character in the LINEART

Return ONLY valid JSON with these three string keys (no markdown fences):
{
  "sceneAction": "1-3 concise sentences describing what is happening in the lineart scene and where each character/object is positioned.",
  "keyDetails": "Detailed comma-separated list of critical colors, facial features (eyes, pupils, face markings), props (held objects), hair colors, and outfit accents that must not be dropped.",
  "styleNotes": "Concise 2D animation vector style guidance (flat cel colors, silhouette rules, strictly 2D, never photorealistic)."
}`;

// Priority preference when picking from models actually available on the user's Gemini key
const PREFERRED_GEMINI_ORDER = [
  "gemini-2.0-flash",
  "gemini-2.0-flash-001",
  "gemini-2.0-flash-lite",
  "gemini-flash-latest",
  "gemini-1.5-flash",
  "gemini-1.5-flash-latest",
  "gemini-2.5-flash-lite",
  "gemini-2.5-flash",
  "gemini-1.5-pro",
];

function parseDataUri(dataUri) {
  const match = String(dataUri || "").match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/);
  if (!match) return null;
  return { mimeType: match[1], base64: match[2] };
}

function parseJsonResponse(text) {
  const cleaned = String(text || "")
    .trim()
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim();
  const parsed = JSON.parse(cleaned);
  return {
    sceneAction: String(parsed.sceneAction || "").trim(),
    keyDetails: String(parsed.keyDetails || "").trim(),
    styleNotes: String(parsed.styleNotes || "").trim(),
  };
}

/**
 * Lists generateContent-capable Gemini models actually available on the configured API key,
 * sorted so fast Flash multimodal models come first.
 */
export async function listAvailableGeminiModels(keyOverride) {
  const key = keyOverride || getVisionKey("gemini");
  if (!key) return [];

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(key)}`,
    { signal: AbortSignal.timeout(20_000) }
  );
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(body?.error?.message || `Gemini model discovery failed (HTTP ${res.status})`);
  }

  const names = (body?.models || [])
    .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes("generateContent"))
    .map((m) => String(m.name || "").replace(/^models\//, ""))
    .filter((name) => name.startsWith("gemini-") && !name.includes("embedding") && !name.includes("tts") && !name.includes("imagen"));

  // Sort by preferred fast multimodal Flash models first
  return names.sort((a, b) => {
    const ia = PREFERRED_GEMINI_ORDER.indexOf(a);
    const ib = PREFERRED_GEMINI_ORDER.indexOf(b);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    const aFlash = a.includes("flash") ? 0 : 1;
    const bFlash = b.includes("flash") ? 0 : 1;
    if (aFlash !== bFlash) return aFlash - bFlash;
    return a.localeCompare(b);
  });
}

async function callGeminiModel(model, key, parts) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(key)}`;

  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ role: "user", parts }],
      generationConfig: {
        temperature: 0.2,
        responseMimeType: "application/json",
      },
    }),
    signal: AbortSignal.timeout(60_000),
  });

  const body = await res.json().catch(() => ({}));
  return { res, body };
}

export async function verifyVisionKey(provider = "gemini") {
  const key = getVisionKey(provider);
  if (!key) {
    return { ok: false, status: 401, message: `${provider} API key is not configured.` };
  }

  const startedAt = Date.now();
  if (provider === "gemini") {
    try {
      const models = await listAvailableGeminiModels(key);
      return {
        ok: true,
        status: 200,
        latencyMs: Date.now() - startedAt,
        recommendedModel: models[0] || null,
        models: models.slice(0, 12),
      };
    } catch (err) {
      return { ok: false, status: 401, latencyMs: Date.now() - startedAt, error: err.message };
    }
  }

  if (provider === "openai") {
    const res = await fetch("https://api.openai.com/v1/models", {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(20_000),
    });
    const body = await res.json().catch(() => ({}));
    return {
      ok: res.ok,
      status: res.status,
      latencyMs: Date.now() - startedAt,
      error: res.ok ? null : body?.error?.message || `HTTP ${res.status}`,
    };
  }

  return { ok: false, status: 400, message: `Unsupported provider: ${provider}` };
}

/**
 * Multimodal Vision Scene Analyst (Google Gemini with live model auto-discovery; OpenAI optional).
 */
export async function analyzeSceneWithVision({ provider = "auto", modelOverride = "", images = [] }) {
  const validImages = images.filter((img) => img?.dataUri && parseDataUri(img.dataUri));
  if (validImages.length === 0) {
    throw new Error("At least one image (color sheet or lineart) is required for vision analysis.");
  }

  let chosen = provider;
  if (chosen === "auto") {
    if (getVisionKey("gemini")) chosen = "gemini";
    else if (getVisionKey("openai")) chosen = "openai";
    else {
      throw new Error(
        "No Vision API key configured. Add a Google Gemini (or OpenAI) key to auto-describe scenes, or use the manual fields / Gradium voice dictation."
      );
    }
  }

  const key = getVisionKey(chosen);
  if (!key) {
    throw new Error(`Vision provider "${chosen}" key is not set.`);
  }

  if (chosen === "gemini") {
    const parts = [{ text: VISION_SYSTEM_INSTRUCTIONS }];
    for (const img of validImages) {
      const parsed = parseDataUri(img.dataUri);
      parts.push({ text: `Image label: ${img.label}` });
      parts.push({ inline_data: { mime_type: parsed.mimeType, data: parsed.base64 } });
    }

    // Auto-discover available models on this key so we never break on unavailable model names
    let candidates = [];
    if (modelOverride) {
      candidates = [modelOverride];
    } else if (process.env.GEMINI_VISION_MODEL) {
      candidates = [process.env.GEMINI_VISION_MODEL];
    } else {
      try {
        const discovered = await listAvailableGeminiModels(key);
        candidates = discovered.slice(0, 4);
      } catch {
        candidates = ["gemini-2.0-flash", "gemini-2.0-flash-lite", "gemini-flash-latest", "gemini-1.5-flash"];
      }
    }

    if (candidates.length === 0) {
      throw new Error("No generateContent-capable Gemini models were found for this API key.");
    }

    let lastErr = "Gemini API call failed";
    for (const model of candidates) {
      const { res, body } = await callGeminiModel(model, key, parts);
      if (res.ok) {
        const rawText = body?.candidates?.[0]?.content?.parts?.[0]?.text || "";
        return {
          provider: "gemini",
          model,
          ...parseJsonResponse(rawText),
        };
      }
      lastErr = body?.error?.message || `Gemini model ${model} returned HTTP ${res.status}`;
      if (res.status !== 404 && res.status !== 429) break;
    }
    throw new Error(lastErr);
  }

  if (chosen === "openai") {
    const content = [
      { type: "text", text: "Analyze these animation reference images and return the JSON description." },
    ];
    for (const img of validImages) {
      content.push({ type: "text", text: `Image label: ${img.label}` });
      content.push({ type: "image_url", image_url: { url: img.dataUri } });
    }

    const model = modelOverride || process.env.OPENAI_VISION_MODEL || "gpt-4o-mini";
    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: VISION_SYSTEM_INSTRUCTIONS },
          { role: "user", content },
        ],
      }),
      signal: AbortSignal.timeout(60_000),
    });

    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(body?.error?.message || `OpenAI API returned HTTP ${res.status}`);
    }

    const rawText = body?.choices?.[0]?.message?.content || "";
    return {
      provider: "openai",
      model,
      ...parseJsonResponse(rawText),
    };
  }

  throw new Error(`Unsupported vision provider: ${chosen}`);
}
