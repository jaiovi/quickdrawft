import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { createServer } from "../src/server.js";
import { buildEspressoPayload, EspressoApiError } from "../src/espresso-client.js";
import { buildAutoPrompt } from "../src/agents.js";
import { frameSvgToResolution, parseSvgMetrics } from "../src/svg-utils.js";
import { sanitizeSvg, validateImageDataUri } from "../src/security.js";
import { OUTPUTS_DIR, getApiKey, setApiKey } from "../src/config.js";

test("Aikido security module sanitizes unsafe SVG and validates image magic bytes", () => {
  const dirty =
    '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>evil()</script><g><image href="https://evil.test/x.png"/><circle cx="10" cy="10" r="5" fill="#111"/></g></svg>';
  const cleaned = sanitizeSvg(dirty);
  assert.equal(cleaned.wasModified, true);
  assert.ok(!cleaned.svg.includes("<script"));
  assert.ok(!cleaned.svg.includes("onload="));
  assert.ok(!cleaned.svg.includes("https://evil.test"));
  assert.ok(cleaned.svg.includes("<circle"));

  const validPng =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6z8AAAAASUVORK5CYII=";
  assert.equal(validateImageDataUri(validPng).ok, true);

  const spoofedPng = "data:image/png;base64,SGVsbG8gd29ybGQ="; // "Hello world" text disguised as PNG
  assert.equal(validateImageDataUri(spoofedPng).ok, false);
});

test("buildEspressoPayload enforces max 1 image and never requests realistic photo", () => {
  const payload = buildEspressoPayload({
    prompt: "flat 2D colorize",
    images: [{ dataUri: "data:image/png;base64,AAAA" }],
  });

  assert.equal(payload.photo, undefined);
  assert.ok(Array.isArray(payload.messages[0].content));
  assert.equal(payload.messages[0].content.length, 2);

  assert.throws(
    () =>
      buildEspressoPayload({
        prompt: "two images",
        images: [
          { dataUri: "data:image/png;base64,AAAA" },
          { dataUri: "data:image/png;base64,BBBB" },
        ],
      }),
    (err) => err instanceof EspressoApiError && err.code === "too_many_reference_images"
  );
});

test("frameSvgToResolution defaults to auto native size and frames proportionally in manual mode", () => {
  const raw =
    '<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="432" viewBox="0 0 1024 432"><g><!--cocoa pod--><circle cx="200" cy="200" r="30" fill="#6ca332"/></g></svg>';

  const fAuto = frameSvgToResolution(raw);
  assert.equal(fAuto.mode, "auto");
  assert.equal(fAuto.width, 1024);
  assert.equal(fAuto.height, 432);
  assert.equal(fAuto.svg, raw);

  const f1080 = frameSvgToResolution(raw, { resolutionMode: "manual", width: 1920, height: 1080, paddingPct: 4 });
  assert.equal(f1080.mode, "manual");
  assert.equal(f1080.width, 1920);
  assert.equal(f1080.height, 1080);
  assert.ok(f1080.svg.includes('width="1920" height="1080" viewBox="0 0 1920 1080"'));
  assert.ok(f1080.svg.includes("<!--cocoa pod-->"));

  const f4k = frameSvgToResolution(raw, { resolutionMode: "manual", width: 3840, height: 2160, paddingPct: 0 });
  assert.equal(f4k.width, 3840);
  assert.equal(f4k.height, 2160);
  assert.ok(f4k.svg.includes('width="3840" height="2160" viewBox="0 0 3840 2160"'));

  const metrics = parseSvgMetrics(raw);
  assert.deepEqual(metrics.componentComments, ["cocoa pod"]);
  assert.deepEqual(metrics.fills, ["#6ca332"]);
});

test("buildAutoPrompt is completely general and emphasizes 2D style, scene action, eyes & props", () => {
  const prompt = buildAutoPrompt({
    mode: "combined-colorize",
    hasColorRef: true,
    sceneAction: "Hero holding a glowing lantern on the left while sidekick jumps on the right",
    keyDetails: "Large amber eyes with triangular pupils, green cocoa pod",
  });
  assert.ok(prompt.includes("LINEART TO COLOR"));
  assert.ok(prompt.includes("glowing lantern"));
  assert.ok(prompt.includes("triangular pupils"));
  assert.ok(prompt.includes("NEVER photorealistic"));
});

test("end-to-end 2D pipeline stitches board, sends photo=false, frames to 1920x1080 + tight crop", async () => {
  const sampleSvg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="544" viewBox="0 0 1024 544"><g><!--eyes--><circle cx="120" cy="120" r="14" fill="#fbc658"/></g><g><!--cocoa pod--><ellipse cx="220" cy="260" rx="22" ry="12" fill="#6ca332"/></g><g><!--outfit--><rect x="80" y="200" width="80" height="100" fill="#b90943"/></g></svg>';

  let sawPhotoFlag = null;
  let receivedImgCount = 0;

  const mockEspresso = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      sawPhotoFlag = Boolean(body.photo);
      const content = body.messages?.[0]?.content;
      receivedImgCount = Array.isArray(content)
        ? content.filter((p) => p.type === "image_url").length
        : 0;

      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          id: "chatcmpl-2d",
          object: "chat.completion",
          model: "espresso",
          choices: [{ index: 0, message: { role: "assistant", content: sampleSvg } }],
        })
      );
    });
  });

  await new Promise((resolve) => mockEspresso.listen(0, resolve));
  const mockPort = mockEspresso.address().port;
  const prevBase = process.env.ESPRESSO_BASE_URL;
  const prevKey = getApiKey();
  process.env.ESPRESSO_BASE_URL = `http://127.0.0.1:${mockPort}/v1`;
  setApiKey("test-key-1234567890", { persist: false });

  const server = createServer();
  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  const filesToClean = [];

  try {
    const statusRes = await fetch(`${base}/api/status`);
    assert.equal(statusRes.status, 200);

    const runRes = await fetch(`${base}/api/run?stream=0`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "combined-colorize",
        colorRef: "characters",
        lineart: "reference_scene",
        sceneAction: "Left character holds green cocoa pod",
        keyDetails: "Golden tilted eyes with triangular pupils, green cocoa pod",
        targetWidth: 1920,
        targetHeight: 1080,
        paddingPct: 4,
      }),
    });

    assert.equal(runRes.status, 200);
    const json = await runRes.json();
    assert.equal(json.summary.succeeded, 1);
    assert.equal(sawPhotoFlag, false);
    assert.equal(receivedImgCount, 1);

    const task = json.summary.results[0];
    assert.equal(task.resolution.width, 1920);
    assert.equal(task.resolution.height, 1080);
    assert.ok(task.framedSvg.includes('width="1920" height="1080"'));
    assert.ok(task.tightSvg.includes('viewBox="0 0 1024 544"'));
    assert.equal(task.qa.passed, true);

    filesToClean.push(
      path.join(OUTPUTS_DIR, path.basename(task.boardUrl)),
      path.join(OUTPUTS_DIR, task.saved.framedSvgFile),
      path.join(OUTPUTS_DIR, task.saved.tightSvgFile)
    );
    for (const f of filesToClean) assert.ok(fs.existsSync(f));
  } finally {
    setApiKey(prevKey, { persist: false });
    if (prevBase === undefined) delete process.env.ESPRESSO_BASE_URL;
    else process.env.ESPRESSO_BASE_URL = prevBase;
    for (const f of filesToClean) {
      if (fs.existsSync(f)) fs.unlinkSync(f);
    }
    await new Promise((resolve) => server.close(resolve));
    await new Promise((resolve) => mockEspresso.close(resolve));
  }
});
