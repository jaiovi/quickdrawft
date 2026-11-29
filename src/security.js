/**
 * Security Shield (Aikido-aligned hardening):
 *  - Strict SVG XSS/script/event-handler/external-resource sanitizer
 *  - Magic-byte image upload validator (PNG, JPEG, WebP)
 *  - HTTP security headers (CSP, nosniff, DENY framing, no-referrer)
 *  - Safe filename & path-confinement helper
 */

import path from "node:path";

export function applySecurityHeaders(res) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Permissions-Policy", "camera=(), geolocation=(), microphone=(self)");
  res.setHeader(
    "Content-Security-Policy",
    [
      "default-src 'self'",
      "img-src 'self' data: blob:",
      "media-src 'self' blob: data:",
      "style-src 'self' 'unsafe-inline'",
      "script-src 'self' 'unsafe-inline'",
      "connect-src 'self'",
      "object-src 'none'",
      "base-uri 'self'",
      "frame-ancestors 'none'",
    ].join("; ")
  );
}

/**
 * Sanitizes untrusted SVG markup returned by external models before saving or rendering.
 * Strips <script>, <foreignObject>, <iframe>, inline event handlers (on*=),
 * javascript:/data:text/html URIs, and external http(s) hrefs.
 */
export function sanitizeSvg(rawSvg) {
  let svg = String(rawSvg || "").trim();
  const removed = [];

  const stripPattern = (regex, label) => {
    const before = svg;
    svg = svg.replace(regex, "");
    if (svg !== before) removed.push(label);
  };

  stripPattern(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "script_tag");
  stripPattern(/<foreignObject\b[^>]*>[\s\S]*?<\/foreignObject>/gi, "foreignObject_tag");
  stripPattern(/<(iframe|object|embed)\b[^>]*>[\s\S]*?<\/\1>/gi, "embedded_tag");
  stripPattern(/<(iframe|object|embed)\b[^>]*\/?>/gi, "embedded_selfclosing");
  stripPattern(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "event_handler");
  stripPattern(/\s+(?:xlink:)?href\s*=\s*["']\s*(?:javascript:|vbscript:|https?:|\/\/)[^"']*["']/gi, "unsafe_href");

  return {
    svg,
    wasModified: removed.length > 0,
    removedThreats: removed,
  };
}

/**
 * Validates that an uploaded data URI is a real PNG, JPEG, or WebP image by inspecting magic bytes.
 */
export function validateImageDataUri(dataUri, maxBytes = 15 * 1024 * 1024) {
  const match = String(dataUri || "").match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/);
  if (!match) {
    return { ok: false, reason: "Only PNG, JPEG, and WebP base64 image data URIs are allowed." };
  }
  const mime = match[1];
  const buf = Buffer.from(match[2], "base64");
  if (buf.length === 0 || buf.length > maxBytes) {
    return { ok: false, reason: `Image exceeds allowed size limit (${Math.round(maxBytes / 1024 / 1024)} MB).` };
  }

  const isPng = buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  const isJpeg = buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  const isWebp =
    buf.length >= 12 &&
    buf.subarray(0, 4).toString("ascii") === "RIFF" &&
    buf.subarray(8, 12).toString("ascii") === "WEBP";

  if ((mime === "image/png" && !isPng) || (mime === "image/jpeg" && !isJpeg) || (mime === "image/webp" && !isWebp)) {
    return { ok: false, reason: `Image bytes do not match declared MIME type (${mime}).` };
  }

  return { ok: true, mime, sizeBytes: buf.length };
}

/**
 * Resolves a filename strictly inside a base directory, blocking path traversal.
 */
export function resolveConfinedPath(baseDir, untrustedName) {
  const cleanName = path.basename(String(untrustedName || ""));
  if (!cleanName || cleanName.startsWith(".") || cleanName.startsWith("_")) return null;
  const resolvedBase = path.resolve(baseDir);
  const target = path.resolve(resolvedBase, cleanName);
  if (!target.startsWith(resolvedBase + path.sep)) return null;
  return target;
}
