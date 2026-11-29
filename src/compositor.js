import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { OUTPUTS_DIR, ROOT_DIR } from "./config.js";
import { LOCAL_ASSETS } from "./knowledge.js";
import { validateImageDataUri } from "./security.js";

const execFileAsync = promisify(execFile);

function ensureOutputsDir() {
  if (!fs.existsSync(OUTPUTS_DIR)) {
    fs.mkdirSync(OUTPUTS_DIR, { recursive: true });
  }
}

/**
 * Resolves either a local asset ID/filename or a data URI upload into a local file path.
 * Returns { filePath, label, cleanupPath } where cleanupPath is set for temporary decoded uploads.
 */
function materializeImageInput(input, fallbackLabel) {
  if (!input) return null;

  if (typeof input === "string") {
    const asset = LOCAL_ASSETS.find((a) => a.id === input || a.filename === input);
    if (!asset) return null;
    const absPath = path.join(ROOT_DIR, asset.filename);
    if (!fs.existsSync(absPath)) return null;
    return {
      id: asset.id,
      filename: asset.filename,
      filePath: absPath,
      label: fallbackLabel || asset.title,
      cleanupPath: null,
    };
  }

  if (typeof input === "object" && input.dataUri && input.dataUri.startsWith("data:image/")) {
    const check = validateImageDataUri(input.dataUri);
    if (!check.ok) {
      throw new Error(`Security upload validation failed: ${check.reason}`);
    }
    ensureOutputsDir();
    const match = input.dataUri.match(/^data:image\/([a-zA-Z0-9+.-]+);base64,(.+)$/);
    if (!match) return null;
    const ext = match[1] === "jpeg" ? "jpg" : match[1];
    const tmpName = `_upload-${crypto.randomBytes(4).toString("hex")}.${ext}`;
    const tmpPath = path.join(OUTPUTS_DIR, tmpName);
    fs.writeFileSync(tmpPath, Buffer.from(match[2], "base64"));
    return {
      id: input.id || "custom-upload",
      filename: input.filename || tmpName,
      filePath: tmpPath,
      label: fallbackLabel || input.filename || "Uploaded Image",
      cleanupPath: tmpPath,
    };
  }

  return null;
}

const SWIFT_COMPOSITOR_SCRIPT = `
import Foundation
import AppKit

let args = CommandLine.arguments
if args.count < 4 {
    fputs("Usage: compositor <outPath> <colorRefPath> <lineartPath> [style1Path] [style2Path]\\n", stderr)
    exit(1)
}

let outPath = args[1]
let colorRefPath = args[2]
let lineartPath = args[3]
let extraStylePaths = args.count > 4 ? Array(args[4...]) : []

func loadImg(_ path: String) -> NSImage {
    guard let img = NSImage(contentsOfFile: path) else {
        fputs("Failed to load image: \\(path)\\n", stderr)
        exit(2)
    }
    return img
}

let colorRef = loadImg(colorRefPath)
let lineart = loadImg(lineartPath)
let styleImgs = extraStylePaths.map { loadImg($0) }

let pad: CGFloat = 24
let headerH: CGFloat = 44
let mainH: CGFloat = 720

let colorW = round(colorRef.size.width * (mainH / max(1, colorRef.size.height)))
let lineartW = round(lineart.size.width * (mainH / max(1, lineart.size.height)))

var bottomStripH: CGFloat = 0
if !styleImgs.isEmpty {
    bottomStripH = 340
}

let topRowW = pad + colorW + pad + lineartW + pad
let totalW = max(topRowW, 1024)
let totalH = pad + bottomStripH + (bottomStripH > 0 ? pad + 28 : 0) + mainH + headerH

guard let rep = NSBitmapImageRep(
    bitmapDataPlanes: nil,
    pixelsWide: Int(totalW),
    pixelsHigh: Int(totalH),
    bitsPerSample: 8,
    samplesPerPixel: 4,
    hasAlpha: true,
    isPlanar: false,
    colorSpaceName: .deviceRGB,
    bytesPerRow: 0,
    bitsPerPixel: 0
) else {
    fputs("Failed to allocate bitmap\\n", stderr)
    exit(3)
}

NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)

NSColor.white.setFill()
NSRect(x: 0, y: 0, width: totalW, height: totalH).fill()

let topRowY = pad + (bottomStripH > 0 ? bottomStripH + pad + 28 : 0)

// Draw subtle divider border around panels
NSColor(calibratedWhite: 0.88, alpha: 1.0).setStroke()
let colorRect = NSRect(x: pad, y: topRowY, width: colorW, height: mainH)
let lineartRect = NSRect(x: pad + colorW + pad, y: topRowY, width: lineartW, height: mainH)

colorRef.draw(in: colorRect)
lineart.draw(in: lineartRect)

let borderPath1 = NSBezierPath(rect: colorRect)
borderPath1.lineWidth = 2
borderPath1.stroke()

let borderPath2 = NSBezierPath(rect: lineartRect)
borderPath2.lineWidth = 2
borderPath2.stroke()

let labelAttrs: [NSAttributedString.Key: Any] = [
    .font: NSFont.boldSystemFont(ofSize: 20),
    .foregroundColor: NSColor.black
]
let subAttrs: [NSAttributedString.Key: Any] = [
    .font: NSFont.boldSystemFont(ofSize: 16),
    .foregroundColor: NSColor.darkGray
]

"COLOR REFERENCE".draw(at: NSPoint(x: pad, y: totalH - 34), withAttributes: labelAttrs)
"LINEART TO COLOR (OUTPUT THIS SCENE ONLY)".draw(at: NSPoint(x: pad + colorW + pad, y: totalH - 34), withAttributes: labelAttrs)

if !styleImgs.isEmpty {
    "CHARACTER DESIGN RULES (PROPORTIONS & FEATURES)".draw(at: NSPoint(x: pad, y: pad + bottomStripH + 6), withAttributes: subAttrs)
    let availW = totalW - pad * CGFloat(styleImgs.count + 1)
    let slotW = floor(availW / CGFloat(styleImgs.count))
    for (idx, sImg) in styleImgs.enumerated() {
        let scale = min(slotW / max(1, sImg.size.width), bottomStripH / max(1, sImg.size.height))
        let dw = round(sImg.size.width * scale)
        let dh = round(sImg.size.height * scale)
        let dx = pad + CGFloat(idx) * (slotW + pad) + floor((slotW - dw) / 2)
        let dy = pad + floor((bottomStripH - dh) / 2)
        let r = NSRect(x: dx, y: dy, width: dw, height: dh)
        sImg.draw(in: r)
        NSBezierPath(rect: r).stroke()
    }
}

NSGraphicsContext.restoreGraphicsState()

guard let png = rep.representation(using: .png, properties: [:]) else {
    fputs("Failed to encode PNG\\n", stderr)
    exit(4)
}

try png.write(to: URL(fileURLWithPath: outPath))
print("\\(Int(totalW))x\\(Int(totalH))")
`;

/**
 * Combines a character color sheet + target lineart (+ optional style guides)
 * into ONE single composite PNG so we respect Espresso's "max 1 reference image" limit
 * while giving the model BOTH the exact lineart poses AND the exact character colors.
 */
export async function buildCompositeReferenceBoard({
  runId,
  colorRef = "characters",
  lineart = "reference_scene",
  styleGuides = [],
}) {
  ensureOutputsDir();

  const colorMat = materializeImageInput(colorRef, "COLOR REFERENCE");
  const lineartMat = materializeImageInput(lineart, "LINEART TO COLOR");
  const styleMats = (styleGuides || [])
    .map((s) => materializeImageInput(s, "STYLE GUIDE"))
    .filter(Boolean);

  if (!colorMat || !lineartMat) {
    throw new Error("Both a color reference image and a lineart image are required to build a composite board.");
  }

  const outFilename = `${runId || Date.now()}-composite-board.png`;
  const outPath = path.join(OUTPUTS_DIR, outFilename);

  const scriptPath = path.join(OUTPUTS_DIR, `_compositor-${crypto.randomBytes(3).toString("hex")}.swift`);
  fs.writeFileSync(scriptPath, SWIFT_COMPOSITOR_SCRIPT, "utf8");

  try {
    const args = [scriptPath, outPath, colorMat.filePath, lineartMat.filePath, ...styleMats.map((s) => s.filePath)];
    const { stdout } = await execFileAsync("/usr/bin/swift", args, { timeout: 30_000 });
    const dims = stdout.trim();
    const [widthStr, heightStr] = dims.split("x");
    const buffer = fs.readFileSync(outPath);

    return {
      filename: outFilename,
      filePath: outPath,
      url: `/outputs/${outFilename}`,
      width: Number(widthStr) || null,
      height: Number(heightStr) || null,
      sizeBytes: buffer.length,
      dataUri: `data:image/png;base64,${buffer.toString("base64")}`,
      sources: {
        colorRef: colorMat.filename,
        lineart: lineartMat.filename,
        styleGuides: styleMats.map((s) => s.filename),
      },
      layoutDescription:
        styleMats.length > 0
          ? `Top-left: COLOR REFERENCE (${colorMat.filename}); Top-right: LINEART TO COLOR (${lineartMat.filename}); Bottom strip: DESIGN RULES (${styleMats
              .map((s) => s.filename)
              .join(", ")}).`
          : `Left panel: COLOR REFERENCE (${colorMat.filename}); Right panel: LINEART TO COLOR (${lineartMat.filename}).`,
    };
  } finally {
    if (fs.existsSync(scriptPath)) fs.unlinkSync(scriptPath);
    for (const m of [colorMat, lineartMat, ...styleMats]) {
      if (m?.cleanupPath && fs.existsSync(m.cleanupPath)) {
        fs.unlinkSync(m.cleanupPath);
      }
    }
  }
}
