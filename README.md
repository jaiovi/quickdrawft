# 2D Animation Lineart Colorizer (F13 Espresso Multi-Agent Studio)

A general-purpose, zero-dependency Node.js multi-agent web studio that takes any **2D character color reference sheet** and **rough lineart frame**, combines them into a single reference board for the **F13 Espresso API**, and outputs **pure 2D flat-color transparent vector SVGs & PNGs** at any configurable resolution (default `1920×1080`) ready for animation compositing.

---

## Features

- **Pure 2D Vector Output Only**: Never requests or displays realistic/3D photos (`photo: false` always). Exports clean flat-color 2D SVGs and transparent 2D PNGs rendered directly from the 2D SVG.
- **Single-Image Board Compositor (`src/compositor.js`)**: Automatically stitches your **Color Sheet + Lineart Frame** (plus optional Style Guides) into one reference PNG to work cleanly within Espresso's 1-image-per-request limit.
- **Scene & Detail Guidance (Two Ways)**:
  1. General manual fields for **Scene Action** and **Key Details / Eyes / Props** (no extra API keys needed).
  2. Optional **Vision Scene Analyst** (`GEMINI_API_KEY` or `OPENAI_API_KEY`) that inspects your uploaded images and auto-fills scene actions, eye shapes/pupils, face markings, and small props before calling Espresso.
- **Configurable Resolution & Framing (`src/svg-utils.js`)**:
  - Set any `Width × Height` (presets for `1920×1080`, `2560×1440`, `3840×2160`, `1080×1080`, `1080×1920`, or custom).
  - Exports both **Proportionally Framed (`W × H` transparent canvas, no stretching)** and **Tight-Cropped Bounds** as 2D SVG and transparent 2D PNG.
- **White General-Purpose Studio UI**: Drag-and-drop any project images, preview the combined board + generated prompt, check alignment with **Overlay Lineart (Multiply)**, and inspect extracted color swatches & `<g>` layers.

---

## Setup & API Keys

Requires **Node.js 20+** on macOS (uses built-in Swift/AppKit for zero-dependency image stitching).

### 1. Set your F13 Espresso API Key
Keys are valid for 48 hours and stay server-side only.

- **Via `.env` (recommended)**:
  ```bash
  cp .env.example .env
  ```
  Add `ESPRESSO_API_KEY=your_key_here` (and optionally `GEMINI_API_KEY` or `OPENAI_API_KEY` for Vision auto-describe).
- **Or via terminal**:
  ```bash
  export ESPRESSO_API_KEY="your_key_here"
  ```
- **Or in the Web UI**: paste your key in the top bar and click **Set & Verify**.

### 2. Run the Server
```bash
npm start
```
Open **http://localhost:3000**.

### 3. Run Tests
```bash
npm test
```

---

## Multi-Agent Pipeline

1. **`vision-scene-analyst`** — Optional Gemini/OpenAI vision pass (or user scene/detail inputs) identifying actions, eyes/pupils, and small props.
2. **`reference-compositor`** — Stitches Color Sheet + Lineart (+ optional Style Guides) into 1 labeled board PNG.
3. **`prompt-architect`** — Builds a strict 2D flat-color compositing prompt emphasizing scene actions, eye details, props, and transparent background.
4. **`espresso-worker` + `compositing-qa`** — Calls Espresso (`300s` timeout, rate-limited `< 2 req/s`, `photo: false`), frames the returned 2D SVG proportionally to your configured `W × H` + tight-cropped bounds, and saves outputs to `outputs/`.
