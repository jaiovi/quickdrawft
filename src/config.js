import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, "..");
export const PUBLIC_DIR = path.join(ROOT_DIR, "public");
export const OUTPUTS_DIR = path.join(ROOT_DIR, "outputs");
export const ENV_PATH = path.join(ROOT_DIR, ".env");

export const DEFAULT_BASE_URL = "https://ls-espresso-openai-yezmxbhcwq-ew.a.run.app/v1";
export const DEFAULT_MODEL = "espresso";
export const REQUEST_TIMEOUT_MS = 300_000; // 300 seconds per Espresso spec
export const MIN_REQUEST_INTERVAL_MS = 600; // Safely below 2 req/s limit
export const MAX_PROMPT_CHARS = 8_000;

export function loadDotEnv(filePath = ENV_PATH) {
  if (!fs.existsSync(filePath)) return;
  const content = fs.readFileSync(filePath, "utf8");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx === -1) continue;
    const key = line.slice(0, eqIdx).trim();
    let value = line.slice(eqIdx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (key && !(key in process.env)) {
      process.env[key] = value;
    }
  }
}

loadDotEnv();

function persistEnvVar(envKey, cleaned) {
  let lines = [];
  if (fs.existsSync(ENV_PATH)) {
    lines = fs.readFileSync(ENV_PATH, "utf8").split(/\r?\n/);
  }
  let replaced = false;
  const nextLines = lines.map((line) => {
    if (line.trim().startsWith(`${envKey}=`)) {
      replaced = true;
      return `${envKey}=${cleaned}`;
    }
    return line;
  });
  if (!replaced) {
    nextLines.push(`${envKey}=${cleaned}`);
  }
  fs.writeFileSync(ENV_PATH, nextLines.join("\n").replace(/\n+$/, "\n"), "utf8");
}

function maskKey(key) {
  if (!key) return null;
  if (key.length <= 10) return `${key.slice(0, 2)}***`;
  return `${key.slice(0, 6)}...${key.slice(-4)}`;
}

let runtimeApiKey = process.env.ESPRESSO_API_KEY || "";
let runtimeGeminiKey = process.env.GEMINI_API_KEY || "";
let runtimeOpenAiKey = process.env.OPENAI_API_KEY || "";
let runtimeGradiumKey = process.env.GRADIUM_API_KEY || "";

export function getApiKey() {
  return runtimeApiKey || process.env.ESPRESSO_API_KEY || "";
}

export function setApiKey(key, { persist = false } = {}) {
  const cleaned = String(key ?? "").trim();
  runtimeApiKey = cleaned;
  process.env.ESPRESSO_API_KEY = cleaned;
  if (persist) persistEnvVar("ESPRESSO_API_KEY", cleaned);
}

export function getVisionKey(provider) {
  if (provider === "gemini") return runtimeGeminiKey || process.env.GEMINI_API_KEY || "";
  if (provider === "openai") return runtimeOpenAiKey || process.env.OPENAI_API_KEY || "";
  return "";
}

export function setVisionKey(provider, key, { persist = false } = {}) {
  const cleaned = String(key ?? "").trim();
  if (provider === "gemini") {
    runtimeGeminiKey = cleaned;
    process.env.GEMINI_API_KEY = cleaned;
    if (persist) persistEnvVar("GEMINI_API_KEY", cleaned);
  } else if (provider === "openai") {
    runtimeOpenAiKey = cleaned;
    process.env.OPENAI_API_KEY = cleaned;
    if (persist) persistEnvVar("OPENAI_API_KEY", cleaned);
  }
}

export function getGradiumKey() {
  return runtimeGradiumKey || process.env.GRADIUM_API_KEY || "";
}

export function setGradiumKey(key, { persist = false } = {}) {
  const cleaned = String(key ?? "").trim();
  runtimeGradiumKey = cleaned;
  process.env.GRADIUM_API_KEY = cleaned;
  if (persist) persistEnvVar("GRADIUM_API_KEY", cleaned);
}

export function getConfig() {
  const espressoKey = getApiKey();
  const geminiKey = getVisionKey("gemini");
  const openaiKey = getVisionKey("openai");
  const gradiumKey = getGradiumKey();
  return {
    baseUrl: (process.env.ESPRESSO_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, ""),
    model: process.env.ESPRESSO_MODEL || DEFAULT_MODEL,
    port: Number(process.env.PORT || 3000),
    timeoutMs: REQUEST_TIMEOUT_MS,
    minIntervalMs: MIN_REQUEST_INTERVAL_MS,
    hasApiKey: Boolean(espressoKey),
    maskedKey: maskKey(espressoKey),
    vision: {
      gemini: { configured: Boolean(geminiKey), maskedKey: maskKey(geminiKey) },
      openai: { configured: Boolean(openaiKey), maskedKey: maskKey(openaiKey) },
    },
    gradium: {
      configured: Boolean(gradiumKey),
      maskedKey: maskKey(gradiumKey),
    },
    security: {
      aikidoHardened: true,
      svgSanitizer: true,
      magicByteUploadValidation: true,
      zeroThirdPartyDeps: true,
    },
  };
}
