/**
 * Pure 2D SVG inspection & resolution framing utilities.
 * Scales lossless vector SVGs into any user-specified transparent canvas (e.g., 1920x1080)
 * proportionally without stretching, while also preserving tight-cropped bounds.
 */

export function parseSvgMetrics(svg) {
  const trimmed = String(svg || "").trim();
  const openTagMatch = trimmed.match(/<svg\b[^>]*>/i);
  const openTag = openTagMatch ? openTagMatch[0] : "";

  let vbX = 0;
  let vbY = 0;
  let vbW = 1024;
  let vbH = 1024;

  const vbMatch = openTag.match(/viewBox\s*=\s*["']\s*([-\d.]+)[,\s]+([-\d.]+)[,\s]+([-\d.]+)[,\s]+([-\d.]+)\s*["']/i);
  if (vbMatch) {
    vbX = Number(vbMatch[1]) || 0;
    vbY = Number(vbMatch[2]) || 0;
    vbW = Number(vbMatch[3]) || 1024;
    vbH = Number(vbMatch[4]) || 1024;
  } else {
    const wMatch = openTag.match(/\bwidth\s*=\s*["']([\d.]+)/i);
    const hMatch = openTag.match(/\bheight\s*=\s*["']([\d.]+)/i);
    if (wMatch) vbW = Number(wMatch[1]) || 1024;
    if (hMatch) vbH = Number(hMatch[1]) || 1024;
  }

  const componentComments = [...trimmed.matchAll(/<!--([^>]+)-->/g)].map((m) => m[1].trim());
  const fills = [
    ...new Set([...trimmed.matchAll(/fill\s*=\s*["'](#[0-9a-fA-F]{3,8})["']/gi)].map((m) => m[1].toLowerCase())),
  ];
  const hasScript = /<script[\s>]/i.test(trimmed);
  const isValidEnvelope = trimmed.startsWith("<svg") && trimmed.endsWith("</svg>");

  return {
    isValidEnvelope,
    hasScript,
    viewBox: { x: vbX, y: vbY, width: vbW, height: vbH },
    componentComments,
    fills,
    byteSize: Buffer.byteLength(trimmed, "utf8"),
  };
}

/**
 * Wraps the inner content of a 2D SVG into either its native resolution ("auto")
 * or an exact target resolution ("manual", e.g. 1920x1080) on a transparent canvas,
 * fitting proportionally and centered (never stretched).
 */
export function frameSvgToResolution(
  rawSvg,
  { resolutionMode = "auto", width = null, height = null, paddingPct = 4 } = {}
) {
  const trimmed = String(rawSvg || "").trim();
  const metrics = parseSvgMetrics(trimmed);
  const srcW = Math.max(1, Math.round(metrics.viewBox.width || 1024));
  const srcH = Math.max(1, Math.round(metrics.viewBox.height || 1024));

  const parsedW = Number(width);
  const parsedH = Number(height);
  const useManual =
    resolutionMode === "manual" &&
    Number.isFinite(parsedW) &&
    Number.isFinite(parsedH) &&
    parsedW >= 64 &&
    parsedH >= 64;

  // Auto mode (default): keep the exact native 2D vector resolution returned by Espresso
  if (!useManual || !metrics.isValidEnvelope) {
    return {
      mode: "auto",
      svg: trimmed,
      width: srcW,
      height: srcH,
      scale: 1,
      offsetX: 0,
      offsetY: 0,
      drawnWidth: srcW,
      drawnHeight: srcH,
      sourceViewBox: metrics.viewBox,
    };
  }

  const targetW = Math.max(64, Math.min(8192, Math.round(parsedW)));
  const targetH = Math.max(64, Math.min(8192, Math.round(parsedH)));
  const pad = Math.max(0, Math.min(25, Number(paddingPct) || 0)) / 100;

  const inner = trimmed
    .replace(/^<svg\b[^>]*>/i, "")
    .replace(/<\/svg>\s*$/i, "")
    .trim();

  const { x: vbX, y: vbY } = metrics.viewBox;
  const usableW = targetW * (1 - pad * 2);
  const usableH = targetH * (1 - pad * 2);
  const scale = Math.min(usableW / Math.max(1, metrics.viewBox.width), usableH / Math.max(1, metrics.viewBox.height));

  const drawnW = metrics.viewBox.width * scale;
  const drawnH = metrics.viewBox.height * scale;
  const offsetX = (targetW - drawnW) / 2 - vbX * scale;
  const offsetY = (targetH - drawnH) / 2 - vbY * scale;

  const framedSvg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${targetW}" height="${targetH}" viewBox="0 0 ${targetW} ${targetH}" preserveAspectRatio="xMidYMid meet">`,
    `  <g id="compositing-frame" transform="translate(${offsetX.toFixed(2)} ${offsetY.toFixed(2)}) scale(${scale.toFixed(6)})">`,
    inner,
    `  </g>`,
    `</svg>`,
  ].join("\n");

  return {
    mode: "manual",
    svg: framedSvg,
    width: targetW,
    height: targetH,
    scale,
    offsetX,
    offsetY,
    drawnWidth: Math.round(drawnW),
    drawnHeight: Math.round(drawnH),
    sourceViewBox: metrics.viewBox,
  };
}
