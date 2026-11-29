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
 * Wraps the inner content of a 2D SVG into an exact target resolution (e.g. 1920x1080)
 * on a transparent canvas, fitting proportionally and centered (never stretched).
 */
export function frameSvgToResolution(
  rawSvg,
  { width = 1920, height = 1080, paddingPct = 4 } = {}
) {
  const targetW = Math.max(64, Math.min(8192, Math.round(Number(width) || 1920)));
  const targetH = Math.max(64, Math.min(8192, Math.round(Number(height) || 1080)));
  const pad = Math.max(0, Math.min(25, Number(paddingPct) || 0)) / 100;

  const trimmed = String(rawSvg || "").trim();
  const metrics = parseSvgMetrics(trimmed);
  if (!metrics.isValidEnvelope) {
    return {
      svg: trimmed,
      width: targetW,
      height: targetH,
      scale: 1,
      offsetX: 0,
      offsetY: 0,
      sourceViewBox: metrics.viewBox,
    };
  }

  // Extract everything inside <svg ...>...</svg>
  const inner = trimmed
    .replace(/^<svg\b[^>]*>/i, "")
    .replace(/<\/svg>\s*$/i, "")
    .trim();

  const { x: vbX, y: vbY, width: srcW, height: srcH } = metrics.viewBox;
  const usableW = targetW * (1 - pad * 2);
  const usableH = targetH * (1 - pad * 2);
  const scale = Math.min(usableW / Math.max(1, srcW), usableH / Math.max(1, srcH));

  const drawnW = srcW * scale;
  const drawnH = srcH * scale;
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
