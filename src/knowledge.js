import fs from "node:fs";
import path from "node:path";
import { ROOT_DIR } from "./config.js";

/**
 * Optional local sample files (ignored by .gitignore so the published app stays completely generic).
 * When present in the working folder, the UI offers a one-click "Load Local Sample" helper.
 */
export const LOCAL_ASSETS = [
  {
    id: "characters",
    filename: "characters.png",
    title: "Sample Color Sheet",
    role: "color_reference",
  },
  {
    id: "reference_scene",
    filename: "reference_image.png",
    title: "Sample Storyboard Lineart",
    role: "lineart",
  },
  {
    id: "man_rules",
    filename: "man_rules_design.png",
    title: "Sample Style Guide 1",
    role: "style_guide",
  },
  {
    id: "woman_rules",
    filename: "woman_rules_design.png",
    title: "Sample Style Guide 2",
    role: "style_guide",
  },
];

export const DEFAULT_LOCAL_SAMPLE = {
  colorRef: "characters",
  lineart: "reference_scene",
  styleGuides: [],
  sceneAction:
    "Two 2D animated characters on the ground: on the left, the female character crouches holding a small green cocoa pod in front of her chest while looking right; on the right, the tall skinny male character lies flat face-down with bent knees and one long arm stretched forward touching the tip of her long black hair.",
  keyDetails:
    "Left character: clearly draw large tilted golden-amber cat eyes with sharp dark triangular pupils, red-and-black jaguar mask face paint across eyes and nose, pointed ears, round teal earrings, jet-black long straight hair with blunt bangs, dark crimson bandeau top with gold stripe, crimson-and-ochre wrap skirt, holding a distinct green ribbed cocoa pod in her hand. Right character: spiky jet-black hair (not brown), cream off-white long-sleeve tunic with flared cuffs, crimson sash/trim, wide flared cream trousers, brown sandals.",
  styleNotes:
    "Pure flat 2D cel-shaded vector animation style with crisp geometric shapes and solid color fills. No photorealism, no 3D clay textures, no background clutter.",
};

export function getAvailableAssets() {
  return LOCAL_ASSETS.map((asset) => {
    const absPath = path.join(ROOT_DIR, asset.filename);
    const exists = fs.existsSync(absPath);
    const sizeBytes = exists ? fs.statSync(absPath).size : 0;
    return {
      ...asset,
      exists,
      sizeBytes,
      url: `/assets/${asset.filename}`,
    };
  });
}

export function getLocalSampleInfo() {
  const assets = getAvailableAssets();
  const hasCoreSample =
    assets.some((a) => a.id === "characters" && a.exists) &&
    assets.some((a) => a.id === "reference_scene" && a.exists);
  return {
    available: hasCoreSample,
    assets: assets.filter((a) => a.exists),
    sample: hasCoreSample ? DEFAULT_LOCAL_SAMPLE : null,
  };
}

export function loadAssetAsDataUri(assetId) {
  if (!assetId) return null;
  const asset = LOCAL_ASSETS.find((a) => a.id === assetId || a.filename === assetId);
  if (!asset) return null;
  const absPath = path.join(ROOT_DIR, asset.filename);
  if (!fs.existsSync(absPath)) return null;
  const buffer = fs.readFileSync(absPath);
  return {
    ...asset,
    sizeBytes: buffer.length,
    mimeType: "image/png",
    dataUri: `data:image/png;base64,${buffer.toString("base64")}`,
  };
}
