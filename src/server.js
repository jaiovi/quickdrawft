import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  getConfig,
  setApiKey,
  setVisionKey,
  setGradiumKey,
  OUTPUTS_DIR,
  PUBLIC_DIR,
  ROOT_DIR,
} from "./config.js";
import { getLocalSampleInfo, LOCAL_ASSETS } from "./knowledge.js";
import { EspressoApiError, verifyKey } from "./espresso-client.js";
import { buildAutoPrompt, resolveImageInput, runMultiAgentPipeline } from "./agents.js";
import { buildCompositeReferenceBoard } from "./compositor.js";
import {
  analyzeSceneWithVision,
  listAvailableGeminiModels,
  verifyVisionKey,
} from "./vision-analyst.js";
import { speakWithGradium, transcribeWithGradium } from "./gradium-client.js";
import { applySecurityHeaders, resolveConfinedPath } from "./security.js";

const MAX_BODY_BYTES = 25 * 1024 * 1024; // 25 MB for image/audio uploads

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml; charset=utf-8",
};

function sendJson(res, status, data) {
  const payload = JSON.stringify(data, null, 2);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "Cache-Control": "no-store",
  });
  res.end(payload);
}

function sendFile(res, filePath) {
  if (!filePath || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    sendJson(res, 404, { error: "File not found" });
    return;
  }
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || "application/octet-stream";
  const content = fs.readFileSync(filePath);
  res.writeHead(200, {
    "Content-Type": contentType,
    "Content-Length": content.length,
    "Cache-Control": ext === ".html" ? "no-store" : "public, max-age=60",
  });
  res.end(content);
}

function readRawBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(Object.assign(new Error("Request body too large"), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function readJsonBody(req) {
  const buf = await readRawBody(req);
  const raw = buf.toString("utf8").trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw Object.assign(new Error("Invalid JSON body"), { status: 400 });
  }
}

function listSavedOutputs() {
  if (!fs.existsSync(OUTPUTS_DIR)) return [];
  return fs
    .readdirSync(OUTPUTS_DIR)
    .filter((f) => (f.endsWith(".svg") || f.endsWith(".png")) && !f.startsWith("_"))
    .map((filename) => {
      const stat = fs.statSync(path.join(OUTPUTS_DIR, filename));
      return {
        filename,
        url: `/outputs/${filename}`,
        type: filename.endsWith(".svg") ? "svg" : "png",
        sizeBytes: stat.size,
        modifiedAt: stat.mtime.toISOString(),
      };
    })
    .sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt))
    .slice(0, 60);
}

export function createServer() {
  return http.createServer(async (req, res) => {
    applySecurityHeaders(res);

    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    const pathname = url.pathname;
    const method = req.method || "GET";

    try {
      // Static White Studio UI
      if (method === "GET" && (pathname === "/" || pathname === "/index.html")) {
        return sendFile(res, path.join(PUBLIC_DIR, "index.html"));
      }

      // Optional local sample assets (strict allowlist + path confinement)
      if (method === "GET" && pathname.startsWith("/assets/")) {
        const filename = path.basename(pathname);
        const allowed = LOCAL_ASSETS.some((a) => a.filename === filename);
        if (!allowed) return sendJson(res, 404, { error: "Unknown asset" });
        return sendFile(res, resolveConfinedPath(ROOT_DIR, filename));
      }

      // Saved generated SVGs & composite boards (strict path confinement)
      if (method === "GET" && pathname.startsWith("/outputs/")) {
        const target = resolveConfinedPath(OUTPUTS_DIR, pathname.slice("/outputs/".length));
        return sendFile(res, target);
      }

      // Status, API key state, security shield, and optional local sample
      if (method === "GET" && pathname === "/api/status") {
        return sendJson(res, 200, {
          ok: true,
          config: getConfig(),
          localSample: getLocalSampleInfo(),
        });
      }

      // Saved outputs listing
      if (method === "GET" && pathname === "/api/outputs") {
        return sendJson(res, 200, { outputs: listSavedOutputs() });
      }

      // Set & verify F13 Espresso API key
      if (method === "POST" && pathname === "/api/key") {
        const body = await readJsonBody(req);
        if (typeof body.apiKey !== "string" || !body.apiKey.trim()) {
          return sendJson(res, 400, { error: "apiKey must be a non-empty string" });
        }
        setApiKey(body.apiKey, { persist: Boolean(body.persist) });

        let verification = null;
        if (body.verify !== false) {
          try {
            verification = await verifyKey();
          } catch (err) {
            verification = { ok: false, error: err.message };
          }
        }
        return sendJson(res, 200, {
          ok: true,
          persistedToEnv: Boolean(body.persist),
          config: getConfig(),
          verification,
        });
      }

      // Verify current Espresso API key
      if (method === "GET" && pathname === "/api/verify-key") {
        try {
          const result = await verifyKey();
          return sendJson(res, result.ok ? 200 : result.status || 401, result);
        } catch (err) {
          const status = err instanceof EspressoApiError ? err.status || 401 : 500;
          return sendJson(res, status, {
            ok: false,
            code: err.code || "verify_failed",
            message: err.message,
          });
        }
      }

      // Set & verify Vision LLM API key (Google Gemini or OpenAI)
      if (method === "POST" && pathname === "/api/vision-key") {
        const body = await readJsonBody(req);
        const provider = body.provider === "openai" ? "openai" : body.provider === "gemini" ? "gemini" : "";
        if (!provider) {
          return sendJson(res, 400, { error: 'provider must be "gemini" or "openai"' });
        }
        setVisionKey(provider, body.apiKey || "", { persist: Boolean(body.persist) });
        let verification = null;
        if (body.verify !== false && body.apiKey) {
          try {
            verification = await verifyVisionKey(provider);
          } catch (err) {
            verification = { ok: false, error: err.message };
          }
        }
        return sendJson(res, 200, { ok: true, config: getConfig(), verification });
      }

      // List live Gemini models available on the user's key
      if (method === "GET" && pathname === "/api/gemini-models") {
        try {
          const models = await listAvailableGeminiModels();
          return sendJson(res, 200, { ok: true, models });
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err.message, models: [] });
        }
      }

      // Set Gradium Voice API key
      if (method === "POST" && pathname === "/api/gradium-key") {
        const body = await readJsonBody(req);
        if (typeof body.apiKey !== "string" || !body.apiKey.trim()) {
          return sendJson(res, 400, { error: "apiKey must be a non-empty string" });
        }
        setGradiumKey(body.apiKey, { persist: Boolean(body.persist) });
        return sendJson(res, 200, { ok: true, config: getConfig() });
      }

      // Gradium Speech-to-Text (Voice Scene Director)
      if (method === "POST" && pathname === "/api/voice/transcribe") {
        const audioBuffer = await readRawBody(req, 15 * 1024 * 1024);
        const language = url.searchParams.get("language") || "any";
        const contentType = req.headers["content-type"] || "audio/wav";
        const result = await transcribeWithGradium({ audioBuffer, language, contentType });
        return sendJson(res, 200, { ok: true, ...result });
      }

      // Gradium Text-to-Speech (Voice QA Readout)
      if (method === "POST" && pathname === "/api/voice/speak") {
        const body = await readJsonBody(req);
        const result = await speakWithGradium({ text: body.text, voiceId: body.voiceId });
        res.writeHead(200, {
          "Content-Type": result.contentType,
          "Content-Length": result.audioBuffer.length,
          "Cache-Control": "no-store",
        });
        res.end(result.audioBuffer);
        return;
      }

      // Run Vision Scene Analyst (Google Gemini auto-discovered model or OpenAI)
      if (method === "POST" && pathname === "/api/analyze-scene") {
        const body = await readJsonBody(req);
        const imgs = [];
        const colorImg = resolveImageInput(body.customColorRef || body.colorRef);
        const lineartImg = resolveImageInput(body.customLineart || body.lineart);
        if (colorImg) imgs.push({ label: "COLOR REFERENCE SHEET", dataUri: colorImg.dataUri });
        if (lineartImg) imgs.push({ label: "LINEART SCENE TO COLOR", dataUri: lineartImg.dataUri });
        const guides = Array.isArray(body.styleGuides) ? body.styleGuides : [];
        guides.forEach((g, idx) => {
          const sg = resolveImageInput(g);
          if (sg) imgs.push({ label: `STYLE GUIDE ${idx + 1}`, dataUri: sg.dataUri });
        });

        const analysis = await analyzeSceneWithVision({
          provider: body.provider || "auto",
          modelOverride: body.modelOverride || "",
          images: imgs,
        });
        return sendJson(res, 200, { ok: true, analysis });
      }

      // Preview combined reference board + auto-generated 2D prompt
      if (method === "POST" && pathname === "/api/preview-composite") {
        const body = await readJsonBody(req);
        const colorRef = body.customColorRef || body.colorRef || "";
        const lineart = body.customLineart || body.lineart || "";
        const styleGuides = Array.isArray(body.styleGuides) ? body.styleGuides.filter(Boolean) : [];

        if (!colorRef || !lineart) {
          return sendJson(res, 400, {
            error: "Upload or select both a Color Reference image and a Lineart image to preview a combined board.",
          });
        }

        const board = await buildCompositeReferenceBoard({
          runId: `preview-${Date.now()}`,
          colorRef,
          lineart,
          styleGuides,
        });

        const prompt = buildAutoPrompt({
          mode: body.mode || "combined-colorize",
          hasColorRef: true,
          hasStyleGuides: styleGuides.length > 0,
          sceneAction: body.sceneAction || "",
          keyDetails: body.keyDetails || "",
          styleNotes: body.styleNotes || "",
          manualPrompt: body.prompt || "",
          autoPrompt: body.autoPrompt !== false,
        });

        return sendJson(res, 200, {
          ok: true,
          board: {
            url: board.url,
            width: board.width,
            height: board.height,
            sizeBytes: board.sizeBytes,
            layoutDescription: board.layoutDescription,
            sources: board.sources,
          },
          prompt,
        });
      }

      // Run Multi-Agent 2D Pipeline
      if (method === "POST" && pathname === "/api/run") {
        const body = await readJsonBody(req);
        const wantStream =
          url.searchParams.get("stream") !== "0" &&
          (req.headers.accept || "").includes("text/event-stream");

        if (!wantStream) {
          const events = [];
          const summary = await runMultiAgentPipeline(body, (type, data) => {
            events.push({ type, data });
          });
          return sendJson(res, 200, { summary, events });
        }

        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
        });

        const sendEvent = (type, data) => {
          if (res.writableEnded) return;
          res.write(`event: ${type}\n`);
          res.write(`data: ${JSON.stringify(data)}\n\n`);
        };

        const keepAlive = setInterval(() => {
          if (!res.writableEnded) res.write(": keep-alive\n\n");
        }, 15_000);

        try {
          await runMultiAgentPipeline(body, sendEvent);
        } catch (err) {
          sendEvent("run_error", { message: err?.message || String(err) });
        } finally {
          clearInterval(keepAlive);
          if (!res.writableEnded) res.end();
        }
        return;
      }

      sendJson(res, 404, { error: `Route not found: ${method} ${pathname}` });
    } catch (err) {
      const status = err?.status || 500;
      sendJson(res, status, {
        error: err?.message || "Internal server error",
      });
    }
  });
}

const isMain =
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  const config = getConfig();
  const server = createServer();
  server.listen(config.port, () => {
    console.log(`\nJaiovi QuickDrawFt — 2D Animation Studio (F13 Espresso x Google Gemini x Gradium Voice x Aikido Shield)`);
    console.log(`  URL:              http://localhost:${config.port}`);
    console.log(`  ESPRESSO_API_KEY: ${config.hasApiKey ? `configured (${config.maskedKey})` : "NOT SET"}`);
    console.log(`  GEMINI_API_KEY:   ${config.vision.gemini.configured ? `configured (${config.vision.gemini.maskedKey})` : "optional"}`);
    console.log(`  GRADIUM_API_KEY:  ${config.gradium.configured ? `configured (${config.gradium.maskedKey})` : "optional"}\n`);
  });
}
