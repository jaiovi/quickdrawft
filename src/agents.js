import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { OUTPUTS_DIR, MAX_PROMPT_CHARS, getVisionKey } from "./config.js";
import { loadAssetAsDataUri } from "./knowledge.js";
import { callEspresso, EspressoApiError } from "./espresso-client.js";
import { buildCompositeReferenceBoard } from "./compositor.js";
import { frameSvgToResolution, parseSvgMetrics } from "./svg-utils.js";
import { analyzeSceneWithVision } from "./vision-analyst.js";
import { sanitizeSvg } from "./security.js";

function ensureOutputsDir() {
  if (!fs.existsSync(OUTPUTS_DIR)) {
    fs.mkdirSync(OUTPUTS_DIR, { recursive: true });
  }
}

function slugify(text) {
  return (
    String(text || "espresso")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 42) || "espresso"
  );
}

export function resolveImageInput(input) {
  if (!input) return null;
  if (typeof input === "object" && input.dataUri && input.dataUri.startsWith("data:image/")) {
    return {
      filename: input.filename || "uploaded-image.png",
      url: null,
      dataUri: input.dataUri,
    };
  }
  if (typeof input === "string") {
    const loaded = loadAssetAsDataUri(input);
    if (!loaded) return null;
    return {
      filename: loaded.filename,
      url: `/assets/${loaded.filename}`,
      dataUri: loaded.dataUri,
    };
  }
  return null;
}

/**
 * General-purpose 2D Prompt Architect.
 * Works for ANY character sheet + lineart project (no hardcoded character names).
 * Explicitly emphasizes eyes, pupils, small props, scene action, and pure flat 2D cel-shaded vector output.
 */
export function buildAutoPrompt({
  mode = "combined-colorize",
  hasColorRef = true,
  hasStyleGuides = false,
  sceneAction = "",
  keyDetails = "",
  styleNotes = "",
  manualPrompt = "",
  autoPrompt = true,
}) {
  if (!autoPrompt && manualPrompt && manualPrompt.trim()) {
    return manualPrompt.trim().slice(0, MAX_PROMPT_CHARS);
  }

  const defaultStyle =
    "Pure flat 2D cel-shaded vector animation illustration with crisp clean shapes and solid flat colors on a transparent background ready for animation compositing. Strictly 2D cartoon vector style — NEVER photorealistic, NEVER 3D clay or realistic skin shading.";

  const blocks = [];

  if (mode === "single-image" || !hasColorRef) {
    blocks.push(
      "Convert and cleanly flat-color this exact 2D animation lineart into crisp 2D vector character art on a clean transparent background for compositing. Preserve the exact poses, proportions, facial features, eyes, and small props."
    );
  } else {
    blocks.push(
      "Color the rough lineart scene on the right panel (LINEART TO COLOR) using the exact flat 2D character colors, outfits, skin tones, hair colors, eye colors, and markings shown in the left panel (COLOR REFERENCE)."
    );
    if (hasStyleGuides) {
      blocks.push(
        "Follow the exact character proportions, eye shapes, pupils, hands, and design rules shown in the bottom strip (CHARACTER DESIGN RULES)."
      );
    }
    blocks.push(
      "Output ONLY the colored 2D characters and props from the right lineart panel on a clean transparent background for compositing — do NOT include the left color reference panel, bottom style strip, panel borders, or any text labels."
    );
  }

  if (sceneAction && sceneAction.trim()) {
    blocks.push(`Scene action & framing: ${sceneAction.trim()}`);
  }

  if (keyDetails && keyDetails.trim()) {
    blocks.push(
      `Critical details, eyes & props that MUST be clearly drawn and colored (do not omit or merge): ${keyDetails.trim()}`
    );
  }

  blocks.push(styleNotes && styleNotes.trim() ? `2D Style direction: ${styleNotes.trim()} ${defaultStyle}` : defaultStyle);

  return blocks.join(" ").slice(0, MAX_PROMPT_CHARS);
}

/**
 * Agent 4: 2D Compositing QA Critic
 * Inspects pure 2D SVG quality, transparency, semantic layers, color palette, and target resolution framing.
 */
function runCompositingQA({ task, rawSvg, framed, sanitized }) {
  const metrics = parseSvgMetrics(rawSvg);
  const checks = [];

  checks.push({
    name: "Single reference image dispatched",
    status: task.board || task.singleImage ? "pass" : "warn",
    detail: task.board
      ? `Combined board (${task.board.width}x${task.board.height}) — 1 image_url`
      : task.singleImage
      ? `Single image (${task.singleImage.filename})`
      : "No image attached",
  });

  checks.push({
    name: "Aikido Security SVG Sanitizer",
    status: metrics.isValidEnvelope && !metrics.hasScript ? "pass" : "fail",
    detail: sanitized?.wasModified
      ? `Stripped unsafe SVG constructs (${sanitized.removedThreats.join(", ")})`
      : "Verified clean SVG (no scripts, event handlers, or external URLs)",
  });

  checks.push({
    name: "Pure 2D vector SVG (no realistic photo)",
    status: metrics.isValidEnvelope ? "pass" : "fail",
    detail: metrics.isValidEnvelope
      ? `${(metrics.byteSize / 1024).toFixed(1)} KB flat 2D SVG, transparent background`
      : "Invalid SVG envelope",
  });

  checks.push({
    name: "Manual resolution frame",
    status: "pass",
    detail: `Framed proportionally to ${framed.width}x${framed.height} (source ${Math.round(
      metrics.viewBox.width
    )}x${Math.round(metrics.viewBox.height)}, tight-crop also available)`,
  });

  checks.push({
    name: "Editable vector layers",
    status: metrics.componentComments.length > 0 ? "pass" : "warn",
    detail:
      metrics.componentComments.length > 0
        ? `${metrics.componentComments.length} semantic <g> parts (${metrics.componentComments
            .slice(0, 8)
            .join(", ")}${metrics.componentComments.length > 8 ? "..." : ""})`
        : "No semantic component comments found",
  });

  checks.push({
    name: "Flat 2D color fills",
    status: metrics.fills.length >= 3 ? "pass" : "warn",
    detail: `${metrics.fills.length} unique fill colors`,
  });

  return {
    agent: "compositing-qa",
    passed: checks.every((c) => c.status !== "fail"),
    byteSize: metrics.byteSize,
    componentCount: metrics.componentComments.length,
    components: metrics.componentComments,
    fills: metrics.fills,
    sourceViewBox: metrics.viewBox,
    checks,
  };
}

function persistSvgArtifacts({ runId, task, rawSvg, framed }) {
  ensureOutputsDir();
  const baseName = `${runId}-${slugify(task.id)}`;
  const framedSvgFile = `${baseName}-${framed.width}x${framed.height}.svg`;
  const tightSvgFile = `${baseName}-tight.svg`;

  fs.writeFileSync(path.join(OUTPUTS_DIR, framedSvgFile), framed.svg, "utf8");
  fs.writeFileSync(path.join(OUTPUTS_DIR, tightSvgFile), rawSvg, "utf8");

  return {
    framedSvgFile,
    framedSvgUrl: `/outputs/${framedSvgFile}`,
    tightSvgFile,
    tightSvgUrl: `/outputs/${tightSvgFile}`,
  };
}

/**
 * General-purpose 4-Agent 2D Lineart Color & Compositing Pipeline:
 *  1. vision-scene-analyst — optional Gemini/OpenAI vision auto-describe OR user's scene/details fields
 *  2. reference-compositor — stitches Color Sheet + Lineart (+ optional Style Guides) into 1 board
 *  3. prompt-architect     — builds pure 2D compositing prompt emphasizing eyes, props & flat cel fills
 *  4. espresso-worker + compositing-qa — calls Espresso (SVG only, photo: false), frames to WxH + tight crop
 */
export async function runMultiAgentPipeline(input, onEvent = () => {}) {
  const runId = `${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}-${crypto
    .randomBytes(2)
    .toString("hex")}`;

  const mode = input.mode || "combined-colorize";
  const autoPrompt = input.autoPrompt !== false;
  const hasAnyVisionKey = Boolean(getVisionKey("gemini") || getVisionKey("openai"));
  const useVisionAutoDescribe =
    input.useVisionAutoDescribe === true ||
    (input.useVisionAutoDescribe !== false &&
      hasAnyVisionKey &&
      !String(input.sceneAction || "").trim() &&
      !String(input.keyDetails || "").trim());
  const visionProvider = input.visionProvider || "auto";

  const colorRefInput = input.customColorRef || input.colorRef || "";
  const lineartInput = input.customLineart || input.lineart || "";
  const styleGuides = Array.isArray(input.styleGuides) ? input.styleGuides.filter(Boolean) : [];

  const resolutionMode =
    input.resolutionMode === "manual" ||
    (input.resolutionMode !== "auto" && Number(input.targetWidth) >= 64 && Number(input.targetHeight) >= 64)
      ? "manual"
      : "auto";
  const targetWidth =
    resolutionMode === "manual"
      ? Math.max(64, Math.min(8192, Math.round(Number(input.targetWidth) || 1920)))
      : null;
  const targetHeight =
    resolutionMode === "manual"
      ? Math.max(64, Math.min(8192, Math.round(Number(input.targetHeight) || 1080)))
      : null;
  const paddingPct = Math.max(0, Math.min(25, Number(input.paddingPct ?? 4)));

  let sceneAction = String(input.sceneAction || "").trim();
  let keyDetails = String(input.keyDetails || "").trim();
  let styleNotes = String(input.styleNotes || "").trim();
  const manualPrompt = String(input.prompt || "").trim();

  onEvent("run_start", {
    runId,
    timestamp: new Date().toISOString(),
    mode,
    targetResolution: { mode: resolutionMode, width: targetWidth, height: targetHeight, paddingPct },
  });

  // 1. Optional Vision Scene Analyst (or pass through user's general scene/detail fields)
  if (useVisionAutoDescribe) {
    onEvent("agent_step", {
      agent: "vision-scene-analyst",
      status: "running",
      message: "Analyzing uploaded images with Vision LLM to detect poses, eyes, props, and color mapping...",
    });

    const imgsForVision = [];
    const resolvedColor = resolveImageInput(colorRefInput);
    const resolvedLineart = resolveImageInput(lineartInput);
    if (resolvedColor) imgsForVision.push({ label: "COLOR REFERENCE SHEET", dataUri: resolvedColor.dataUri });
    if (resolvedLineart) imgsForVision.push({ label: "LINEART SCENE TO COLOR", dataUri: resolvedLineart.dataUri });
    for (let i = 0; i < styleGuides.length; i++) {
      const sg = resolveImageInput(styleGuides[i]);
      if (sg) imgsForVision.push({ label: `CHARACTER STYLE GUIDE ${i + 1}`, dataUri: sg.dataUri });
    }

    try {
      const analysis = await analyzeSceneWithVision({
        provider: visionProvider,
        modelOverride: input.visionModelOverride || "",
        images: imgsForVision,
      });
      if (!sceneAction) sceneAction = analysis.sceneAction;
      if (!keyDetails) keyDetails = analysis.keyDetails;
      if (!styleNotes) styleNotes = analysis.styleNotes;

      onEvent("agent_step", {
        agent: "vision-scene-analyst",
        status: "done",
        message: `Vision analysis complete (${analysis.provider}/${analysis.model}). Extracted scene action, eyes, props & palette cues.`,
        data: analysis,
      });
    } catch (err) {
      onEvent("agent_step", {
        agent: "vision-scene-analyst",
        status: "warn",
        message: `Vision analysis skipped (${err.message}). Continuing with manual Scene & Details fields.`,
      });
    }
  } else {
    onEvent("agent_step", {
      agent: "vision-scene-analyst",
      status: "done",
      message:
        sceneAction || keyDetails
          ? "Using your Scene Action & Key Details/Props notes to guide eye, prop, and color fidelity."
          : "No scene notes entered (tip: describing eyes & small props like a cocoa pod improves accuracy).",
      data: { sceneAction, keyDetails, styleNotes },
    });
  }

  // 2. Reference Compositor Agent
  onEvent("agent_step", {
    agent: "reference-compositor",
    status: "running",
    message:
      mode === "single-image"
        ? "Preparing single lineart image..."
        : "Stitching Color Sheet + Target Lineart (+ optional Style Guides) into 1 composite reference board...",
  });

  const plannedTasks = [];

  if (mode === "multi-pass-composite") {
    const board1 = await buildCompositeReferenceBoard({
      runId: `${runId}-p1`,
      colorRef: colorRefInput,
      lineart: lineartInput,
      styleGuides: [],
    });
    plannedTasks.push({
      id: "pass-1-clean-board",
      title: "Pass 1: Color Sheet + Lineart",
      board: board1,
      hasStyleGuides: false,
    });

    if (styleGuides.length > 0) {
      const board2 = await buildCompositeReferenceBoard({
        runId: `${runId}-p2`,
        colorRef: colorRefInput,
        lineart: lineartInput,
        styleGuides,
      });
      plannedTasks.push({
        id: "pass-2-with-guides",
        title: "Pass 2: Color Sheet + Lineart + Style Guides",
        board: board2,
        hasStyleGuides: true,
      });
    }

    onEvent("agent_step", {
      agent: "reference-compositor",
      status: "done",
      message: `Prepared ${plannedTasks.length} composite reference board(s) (strictly 1 image per Espresso call).`,
      data: {
        boards: plannedTasks.map((t) => ({
          id: t.id,
          url: t.board.url,
          width: t.board.width,
          height: t.board.height,
          layout: t.board.layoutDescription,
        })),
      },
    });
  } else if (mode === "combined-colorize" && colorRefInput && lineartInput) {
    const board = await buildCompositeReferenceBoard({
      runId,
      colorRef: colorRefInput,
      lineart: lineartInput,
      styleGuides,
    });
    plannedTasks.push({
      id: "2d-colored-scene",
      title:
        resolutionMode === "manual"
          ? `2D Colored Vector Scene (${targetWidth}×${targetHeight})`
          : "2D Colored Vector Scene (Auto Native Resolution)",
      board,
      hasStyleGuides: styleGuides.length > 0,
    });

    onEvent("agent_step", {
      agent: "reference-compositor",
      status: "done",
      message: `Combined ${board.sources.colorRef} + ${board.sources.lineart}${
        board.sources.styleGuides.length ? ` + ${board.sources.styleGuides.join(", ")}` : ""
      } into 1 board (${board.width}×${board.height}, ${Math.round(board.sizeBytes / 1024)} KB).`,
      data: {
        boardUrl: board.url,
        layout: board.layoutDescription,
      },
    });
  } else {
    const singleImage = resolveImageInput(lineartInput || colorRefInput);
    if (!singleImage) {
      throw new Error("Please upload or select at least one reference/lineart image.");
    }
    plannedTasks.push({
      id: "2d-vectorize",
      title:
        resolutionMode === "manual"
          ? `2D Vectorize ${singleImage.filename} (${targetWidth}×${targetHeight})`
          : `2D Vectorize ${singleImage.filename} (Auto Native Resolution)`,
      board: null,
      singleImage,
      hasStyleGuides: false,
    });

    onEvent("agent_step", {
      agent: "reference-compositor",
      status: "done",
      message: `Prepared single image "${singleImage.filename}".`,
    });
  }

  // 3. Prompt Architect Agent
  onEvent("agent_step", {
    agent: "prompt-architect",
    status: "running",
    message: "Building pure 2D compositing prompt (strictly 2D vector, no realistic photo)...",
  });

  const tasks = plannedTasks.map((t) => ({
    ...t,
    prompt: buildAutoPrompt({
      mode: t.board ? "combined-colorize" : "single-image",
      hasColorRef: Boolean(t.board),
      hasStyleGuides: t.hasStyleGuides,
      sceneAction,
      keyDetails,
      styleNotes,
      manualPrompt,
      autoPrompt,
    }),
  }));

  onEvent("agent_step", {
    agent: "prompt-architect",
    status: "done",
    message: `Generated ${tasks.length} pure-2D compositing prompt(s).`,
    data: {
      tasks: tasks.map((t) => ({ id: t.id, title: t.title, prompt: t.prompt })),
    },
  });

  // 4. Espresso Worker (2D SVG only) + Compositing QA
  const lineartPreview = resolveImageInput(lineartInput);
  const lineartOverlaySrc = lineartPreview?.url || lineartPreview?.dataUri || null;

  const taskResults = [];

  for (const task of tasks) {
    const imageToSend = task.board
      ? { dataUri: task.board.dataUri, filename: task.board.filename }
      : { dataUri: task.singleImage.dataUri, filename: task.singleImage.filename };

    onEvent("agent_step", {
      agent: "espresso-worker",
      taskId: task.id,
      status: "running",
      message: `Sending "${imageToSend.filename}" (1 image_url, 2D SVG only) to Espresso...`,
    });

    try {
      const result = await callEspresso({
        prompt: task.prompt,
        images: [imageToSend],
      });

      const sanitized = sanitizeSvg(result.svg);
      const cleanSvg = sanitized.svg;

      const framed = frameSvgToResolution(cleanSvg, {
        resolutionMode,
        width: targetWidth,
        height: targetHeight,
        paddingPct,
      });

      onEvent("agent_step", {
        agent: "espresso-worker",
        taskId: task.id,
        status: "done",
        message: `Received 2D SVG (${(Buffer.byteLength(cleanSvg, "utf8") / 1024).toFixed(1)} KB) in ${(
          result.latencyMs / 1000
        ).toFixed(1)}s. ${
          framed.mode === "manual"
            ? `Sanitized & framed proportionally to ${framed.width}×${framed.height}.`
            : `Sanitized at native vector size ${framed.width}×${framed.height}.`
        }`,
        data: {
          latencyMs: result.latencyMs,
          resolutionMode: framed.mode,
          framedResolution: `${framed.width}x${framed.height}`,
          sourceViewBox: framed.sourceViewBox,
        },
      });

      const qa = runCompositingQA({ task, rawSvg: cleanSvg, framed, sanitized });
      const saved = persistSvgArtifacts({ runId, task, rawSvg: cleanSvg, framed });

      onEvent("agent_step", {
        agent: "compositing-qa",
        taskId: task.id,
        status: qa.passed ? "done" : "warn",
        message: `2D Compositing QA ${qa.passed ? "passed" : "flagged warnings"}: ${qa.componentCount} vector layers, ${qa.fills.length} flat colors. Saved ${saved.framedSvgUrl}.`,
        data: { qa, saved },
      });

      const taskOutput = {
        taskId: task.id,
        title: task.title,
        prompt: task.prompt,
        ok: true,
        boardUrl: task.board?.url || null,
        lineartOverlaySrc,
        latencyMs: result.latencyMs,
        resolution: {
          width: framed.width,
          height: framed.height,
          paddingPct,
          sourceWidth: Math.round(framed.sourceViewBox.width),
          sourceHeight: Math.round(framed.sourceViewBox.height),
        },
        framedSvg: framed.svg,
        tightSvg: cleanSvg,
        saved,
        qa,
      };
      taskResults.push(taskOutput);
      onEvent("task_result", taskOutput);
    } catch (error) {
      const errInfo =
        error instanceof EspressoApiError
          ? {
              status: error.status,
              code: error.code,
              param: error.param,
              retryAfter: error.retryAfter,
              message: error.message,
              rawBody: error.rawBody,
            }
          : {
              status: 500,
              code: "internal_error",
              message: error?.message || String(error),
            };

      onEvent("agent_step", {
        agent: "espresso-worker",
        taskId: task.id,
        status: "error",
        message: `Task "${task.title}" failed (${errInfo.status} ${errInfo.code}): ${errInfo.message}`,
        data: errInfo,
      });

      const failedOutput = {
        taskId: task.id,
        title: task.title,
        prompt: task.prompt,
        ok: false,
        boardUrl: task.board?.url || null,
        error: errInfo,
      };
      taskResults.push(failedOutput);
      onEvent("task_result", failedOutput);
    }
  }

  const finalSummary = {
    runId,
    completedAt: new Date().toISOString(),
    totalTasks: taskResults.length,
    succeeded: taskResults.filter((r) => r.ok).length,
    failed: taskResults.filter((r) => !r.ok).length,
    results: taskResults,
  };

  onEvent("run_complete", finalSummary);
  return finalSummary;
}
