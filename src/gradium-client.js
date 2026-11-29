import { getGradiumKey } from "./config.js";

const GRADIUM_BASE_URL = (process.env.GRADIUM_BASE_URL || "https://api.gradium.ai/api").replace(/\/+$/, "");
const DEFAULT_VOICE_ID = process.env.GRADIUM_VOICE_ID || "Bla6SbVMczYnOhfK";

/**
 * Gradium Speech-to-Text (REST): POST /api/speech/asr
 * Accepts WAV audio bytes and parses NDJSON streaming messages into transcript text.
 */
export async function transcribeWithGradium({ audioBuffer, language = "any", contentType = "audio/wav" }) {
  const apiKey = getGradiumKey();
  if (!apiKey) {
    throw new Error("GRADIUM_API_KEY is not configured. Add it in .env or in the API Keys drawer.");
  }
  if (!audioBuffer || audioBuffer.length === 0) {
    throw new Error("Audio buffer is empty.");
  }

  const jsonConfig = JSON.stringify({ language });
  const url = `${GRADIUM_BASE_URL}/speech/asr?json_config=${encodeURIComponent(jsonConfig)}`;

  const startedAt = Date.now();
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "x-api-key": apiKey,
      "Content-Type": contentType,
    },
    body: audioBuffer,
    signal: AbortSignal.timeout(45_000),
  });

  const rawText = await res.text();
  if (!res.ok) {
    throw new Error(`Gradium STT failed (HTTP ${res.status}): ${rawText.slice(0, 300)}`);
  }

  const parts = [];
  for (const line of rawText.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const msg = JSON.parse(trimmed);
      if (msg.type === "error") {
        throw new Error(msg.message || msg.error || "Gradium STT stream error");
      }
      if (msg.type === "text" && msg.text) {
        parts.push(String(msg.text).trim());
      }
    } catch (err) {
      if (err instanceof SyntaxError) continue;
      throw err;
    }
  }

  return {
    transcript: parts.join(" ").replace(/\s+/g, " ").trim(),
    latencyMs: Date.now() - startedAt,
    residency: res.headers.get("x-gradium-residency") || null,
  };
}

/**
 * Gradium Text-to-Speech (REST): POST /api/speech/tts
 * Returns raw WAV audio bytes (only_audio: true).
 */
export async function speakWithGradium({ text, voiceId = DEFAULT_VOICE_ID }) {
  const apiKey = getGradiumKey();
  if (!apiKey) {
    throw new Error("GRADIUM_API_KEY is not configured. Add it in .env or in the API Keys drawer.");
  }
  const cleaned = String(text || "").trim().slice(0, 800);
  if (!cleaned) {
    throw new Error("Text is required for Gradium TTS.");
  }

  const startedAt = Date.now();
  const res = await fetch(`${GRADIUM_BASE_URL}/speech/tts`, {
    method: "POST",
    headers: {
      "x-api-key": apiKey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      text: cleaned,
      voice_id: voiceId,
      output_format: "wav",
      only_audio: true,
    }),
    signal: AbortSignal.timeout(30_000),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Gradium TTS failed (HTTP ${res.status}): ${errText.slice(0, 300)}`);
  }

  const arrayBuf = await res.arrayBuffer();
  return {
    audioBuffer: Buffer.from(arrayBuf),
    contentType: res.headers.get("content-type") || "audio/wav",
    latencyMs: Date.now() - startedAt,
    residency: res.headers.get("x-gradium-residency") || null,
  };
}
