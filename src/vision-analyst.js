import { getVisionKey } from "./config.js";

const VISION_SYSTEM_INSTRUCTIONS = `You are a 2D animation ink-and-paint supervisor.
You are given a character COLOR REFERENCE sheet, a rough LINEART scene to color, and optionally character STYLE GUIDES.
Your job is to describe precisely what is happening in the LINEART scene and every small visual detail that MUST be preserved and colored accurately by a 2D vector illustration model.

Pay special attention to:
- Exact poses, character placement (left/right), and interactions
- Facial details that models often drop: eye shapes, iris colors, pupil shapes (e.g. triangular, slit, round), face paint/markings, eyebrows, ears, earrings, fangs/expressions
- Small props and held objects (e.g. a green cocoa pod, fruit, tools, hat, cuffs, sandals)
- Exact flat 2D costume colors mapped from the COLOR REFERENCE sheet onto each character in the LINEART

Return ONLY valid JSON with these three string keys (no markdown fences):
{
  "sceneAction": "1-3 concise sentences describing what is happening in the lineart scene and where each character/object is positioned.",
  "keyDetails": "Detailed comma-separated list of critical colors, facial features (eyes, pupils, face markings), props (held objects), and outfit accents that must not be dropped.",
  "styleNotes": "Concise 2D animation vector style guidance (flat cel colors, silhouette rules, no photorealistic shading)."
}`;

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
 * Optional Vision LLM Scene Analyst (supports Gemini or OpenAI).
 * Accepts an array of labeled image data URIs: [{ label, dataUri }]
 */
export async function analyzeSceneWithVision({ provider = "auto", images = [] }) {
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
        "No Vision API key configured. Add a Gemini or OpenAI key in Optional Vision Settings (or fill in Scene Description manually)."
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

    const model = process.env.GEMINI_VISION_MODEL || "gemini-2.5-flash";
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
    if (!res.ok) {
      throw new Error(body?.error?.message || `Gemini API returned HTTP ${res.status}`);
    }

    const rawText = body?.candidates?.[0]?.content?.parts?.[0]?.text || "";
    return {
      provider: "gemini",
      model,
      ...parseJsonResponse(rawText),
    };
  }

  if (chosen === "openai") {
    const content = [{ type: "text", text: "Analyze these animation reference images and return the JSON description." }];
    for (const img of validImages) {
      content.push({ type: "text", text: `Image label: ${img.label}` });
      content.push({ type: "image_url", image_url: { url: img.dataUri } });
    }

    const model = process.env.OPENAI_VISION_MODEL || "gpt-4o-mini";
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
