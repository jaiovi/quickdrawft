# Jaiovi QuickDrawFt

**Multi-agent 2D animation lineart colorizer & compositing studio** — built by **Jesus Sebastian JAIME OVIEDO** for the Big Berlin Hack.

- **Track**: **F13**
- **Partner Technologies**: **Google DeepMind (Gemini)** · **Gradium (Voice)** · **Aikido (Security)**
- **Side Challenges**: **Best use of Gemini** · **Best use of voice with Gradium** · **Most Secure Build**

Turn any rough 2D animation lineart frame + character color reference sheet into **pure 2D flat-color, transparent-background vector SVGs and PNGs** at any configurable resolution (default `1920×1080`) ready to drop straight into animation compositing (After Effects, Toon Boom Harmony, Blender, DaVinci, Premiere).

---

## 4-Technology Multi-Agent Architecture

1. **Google DeepMind (Gemini Vision — `src/vision-analyst.js`)**
   - Dynamically auto-discovers available multimodal Flash models on your API key via `GET /v1beta/models` (e.g., `gemini-2.0-flash`, `gemini-2.0-flash-lite`, `gemini-flash-latest`, `gemini-1.5-flash`) — never breaks on unavailable model IDs.
   - Inspects uploaded Color Reference Sheet + Rough Lineart (+ optional Style Guides) together to extract exact scene actions, poses, eye shapes/pupils, face markings, and small props into structured JSON.
2. **Gradium Voice (`src/gradium-client.js`)**
   - **Voice Scene Director (STT)**: Click **Mic (Gradium)** to dictate what is happening in the scene (English, Spanish, German, French, or Portuguese via `POST https://api.gradium.ai/api/speech/asr`).
   - **Voice QA Readout (TTS)**: Click **Speak QA (Gradium)** on any result to hear a spoken compositing QA summary (`POST https://api.gradium.ai/api/speech/tts`).
3. **F13 Espresso (`src/compositor.js`, `src/espresso-client.js`, `src/svg-utils.js`)**
   - Automatically stitches Color Sheet + Target Lineart (+ optional Style Guides) into **one single reference board PNG** (respecting Espresso's 1-image-per-request limit).
   - Requests **pure 2D vector SVG only** (`photo: false`, zero realistic 3D/clay artifacts), with 300s timeout and FIFO rate-limiting (`< 2 req/s`).
   - Frames the lossless 2D SVG proportionally to **any configurable resolution** (`1920×1080`, `2560×1440`, `3840×2160`, `1080×1080`, `1080×1920`, or custom `W × H`) alongside **tight-cropped bounds**, downloadable as both **2D SVG** and **transparent 2D PNG**.
4. **Aikido Security Hardening (`src/security.js`)**
   - **Zero third-party npm dependencies** (zero supply-chain CVEs for Aikido's repository scan).
   - **Strict SVG XSS Sanitizer**: strips `<script>`, `<foreignObject>`, `<iframe>`, `on*=` event handlers, and external `http(s):` / `javascript:` URIs before saving or rendering any generated SVG.
   - **Magic-Byte Upload Validation**: verifies PNG/JPEG/WebP file signatures server-side before compositing.
   - **HTTP Security Headers & Path Confinement**: strict CSP, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, and confined file serving.

---

## Quick Start

Requires **Node.js 20+** on macOS (uses built-in Swift/AppKit for zero-dependency image compositing).

### 1. Configure API Keys
Copy `.env.example` to `.env` (`.env` is in `.gitignore` and never committed):
```bash
cp .env.example .env
```
Add your keys in `.env` (or paste them inside the Web UI):
```env
ESPRESSO_API_KEY=your_f13_espresso_key
GEMINI_API_KEY=your_google_gemini_key
GRADIUM_API_KEY=your_gradium_api_key
```

### 2. Run the Studio
```bash
npm start
```
Open **http://localhost:3000**.

### 3. Run Tests
```bash
npm test
```
