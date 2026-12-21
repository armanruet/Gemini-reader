<div align="center">

<img src="./build/icon.png" width="104" height="104" alt="Gemini Reader App Icon" />

# Gemini Reader

**An ultra-lightweight native macOS multimodal reader for PDFs, DOCX, Markdown, and webpages—powered by Google Gemini & local `llama.cpp`.**

[![macOS](https://img.shields.io/badge/macOS-12%2B%20Apple%20Silicon-000000?style=flat-square&logo=apple&logoColor=white)](https://github.com/armanruet/Gemini-reader/releases/latest)
[![Architecture](https://img.shields.io/badge/Core-Rust%20%2B%20WKWebView-dea584?style=flat-square&logo=rust&logoColor=white)](#architecture)
[![App Size](https://img.shields.io/badge/Download-~7.4%20MB%20zip-2ea44f?style=flat-square)](#download--install-macos)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue?style=flat-square)](./LICENSE)

[Features](#features) · [Download & Install](#download--install-macos) · [Read Aloud (TTS)](#read-aloud-native-macos--kokoro-82m) · [Local `llama.cpp`](#using-local-llamacpp-models) · [Shortcuts](#keyboard-shortcuts) · [Build from Source](#build-from-source)

</div>

---

## Why Gemini Reader?

Most desktop AI document readers ship a full Electron/Chromium runtime and eat **300–600 MB of RAM** before you even open a PDF. **Gemini Reader** takes a different approach:

- **No Electron, no bundled Chromium, no Node.js runtime, and no Next.js server** in production.
- Built on macOS's native shared **WebKit (`WKWebView`)** + a stripped, compiled **Rust** backend (`axum` + `rusqlite` + `reqwest`).
- **~15 MB** `.app` bundle (**~7.4 MB** compressed download) and **~11 MB** headless Rust core RSS.
- Designed for crisp Retina PDF reading, multimodal figure/chart Q&A, visual annotations, and portable `.greader` study bundles.

---

## Features

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>Multimodal Gemini + Local <code>llama.cpp</code></h3>
      <ul>
        <li><strong>Native Gemini Files API Vision:</strong> Reads PDF pages, charts, tables, diagrams, and equations directly.</li>
        <li><strong>Snip-to-Ask (<code>S</code>):</strong> Draw a box over any chart, formula, or figure to ask your model about it.</li>
        <li><strong>Inline Popover Actions:</strong> Highlight text to <em>Explain</em>, <em>Simplify</em>, or <em>Define</em>—automatically routed to your active model (Gemini or local <code>llama.cpp</code>).</li>
        <li><strong>Clickable Citations:</strong> Jump straight to referenced pages via <code>[p. X]</code> links in answers.</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <h3>High-Craft Reading &amp; Annotations</h3>
      <ul>
        <li><strong>Multi-Format Viewer:</strong> Open PDFs, DOCX (with embedded images), Markdown (with <strong>Mermaid diagrams</strong>, HTML/GFM tables &amp; KaTeX math), and public webpages.</li>
        <li><strong>In-Document Find (<code>⌘F</code>):</strong> Fast search across multi-page PDFs and webpages with match counts, case sensitivity (<code>Aa</code>), and highlighted navigation.</li>
        <li><strong>In-Place Link Browsing:</strong> Clicking links opens webpages inside the same reader view with <code>← Back to Original</code> and scroll restoration.</li>
        <li><strong>Visual Annotations:</strong> Persistent highlights (<code>H</code>), underlines (<code>U</code>), rectangles, circles, and arrows in 4 colors.</li>
        <li><strong>Trackpad Pinch-to-Zoom:</strong> Smooth native WebKit pinch-to-zoom and crisp Retina PDF rendering.</li>
        <li><strong>Read Aloud (0 MB WebKit RAM):</strong> Listen to any highlighted selection or the current page using native macOS Premium/Enhanced voices or an optional local <strong>Kokoro-82M (<code>af_heart</code>)</strong> server.</li>
      </ul>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Immersive Mode &amp; Flexible Workspace</h3>
      <ul>
        <li><strong>Immersive Reading Mode (<code>I</code>):</strong> Distraction-free reading with 4 themes (<em>Paper</em>, <em>Sepia</em>, <em>Night</em>, <em>Contrast</em>) and typography controls.</li>
        <li><strong>Paragraph Focus:</strong> Step paragraph by paragraph with <code>j</code> / <code>k</code>.</li>
        <li><strong>Resizable &amp; Collapsible Panes:</strong> Hide the library sidebar and freely adjust reader, chat, and composer widths.</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <h3>Portable Bundles &amp; Budget Guardrails</h3>
      <ul>
        <li><strong><code>.greader</code> Portable Bundles:</strong> Save (<code>⌘S</code>) and reopen (<code>⌘O</code>, drag-and-drop, or Finder double-click) a single file containing the document, all annotations, and full chat history.</li>
        <li><strong>Monthly Spend Guardrail:</strong> Click the <code>€0.00 / €3</code> pill anytime for a dedicated monthly API cost popover &amp; alert limit editor (with native macOS notifications).</li>
        <li><strong>Live Memory Meter:</strong> Inspect real-time <code>WebKit + Rust Core</code> RAM usage in Settings (<code>⌘,</code>).</li>
      </ul>
    </td>
  </tr>
</table>

---

## Download & Install (macOS)

> [!NOTE]
> **System Requirements:** macOS 12.0 (Monterey) or later on **Apple Silicon (`arm64` — M1 / M2 / M3 / M4)**.

1. Open the [**Latest Release**](https://github.com/armanruet/Gemini-reader/releases/latest) and download **`Gemini-Reader-v0.2.2-macOS-arm64.zip`**.
2. Unzip the archive and drag **`Gemini Reader.app`** into **`/Applications`**.
3. **First-launch Gatekeeper step (unsigned open-source app):**
   Because this free release is not notarized with a paid Apple Developer ID certificate, macOS Gatekeeper blocks browser-downloaded apps until you clear the quarantine attribute once in **Terminal**:
   ```bash
   xattr -cr "/Applications/Gemini Reader.app"
   ```
   *(Alternatively: Right-click `Gemini Reader.app` → **Open**, or allow it under **System Settings → Privacy & Security → Open Anyway**.)*
4. Launch **Gemini Reader**, press **`⌘,`** to open **Settings**, and add your **Google Gemini API Key** from [Google AI Studio](https://aistudio.google.com/api-keys)—or connect a local `llama.cpp` server below.

---

## Read Aloud (Native macOS & Kokoro-82M)

Highlight any passage and click the **speaker icon** next to **Ask**, or click **Listen** in the top bar to hear the current PDF page or webpage:

- **Native macOS Voices (Default · 0 MB WebKit RAM):** Uses macOS's built-in system voices out-of-the-box—automatically prioritizing installed Apple **Premium / Enhanced** neural voices (download more under *macOS System Settings → Accessibility → Spoken Content*).
- **Optional Local Kokoro-82M (`af_heart`):** Switch to **Kokoro-82M** in **Settings (`⌘,`)** and point to any local OpenAI-compatible `/v1/audio/speech` server (default `http://127.0.0.1:8880`), such as [`mlx-audio`](https://github.com/Blaizzy/mlx-audio) (`uvx --from mlx-audio mlx_audio.server --port 8880`) or `Kokoro-FastAPI`. Because inference runs outside WebKit, your reader stays lightweight at idle.

---

## Using Local `llama.cpp` Models

Gemini Reader supports any OpenAI-compatible **`llama-server`** instance for 100% private, zero-cost offline reading:

1. Start `llama-server` locally (for example on port `8080`):
   ```bash
   llama-server -m /path/to/your-model.gguf --port 8080
   ```
2. Open **Gemini Reader** and select any detected `llama.cpp` model from the model dropdown in the chat header (or configure a custom endpoint URL in **Settings `⌘,`**).
3. Chat, **Explain**, **Simplify**, and **Define** all automatically route to your selected local model—zero Gemini API calls are made while a local model is active.

> [!TIP]
> PDF text extraction runs **on-demand** only when chatting with a local model, keeping memory usage minimal during normal reading and Gemini vision sessions.

---

## Keyboard Shortcuts

| Shortcut | Action |
| :--- | :--- |
| `⌘F` | Find in document (multi-page PDFs, webpages, DOCX, Markdown; `↵` / `⇧↵` to step) |
| `⌘O` | Open a `.greader` portable bundle |
| `⌘S` | Save current document + annotations + chat as a `.greader` bundle |
| `⌘,` | Open Settings (Gemini API key, `llama.cpp` URL, EUR spend alert, RAM meter) |
| `H` / `U` | Toggle Highlight / Underline annotation tool on PDFs |
| `S` | Snip-to-Ask region capture tool |
| `I` | Toggle Immersive Reading Mode |
| `j` / `k` | Next / Previous paragraph in Paragraph Focus mode |
| `Pinch` or `⌘+` / `⌘-` | Smooth zoom in / zoom out |

---

## Architecture

```mermaid
flowchart LR
  UI["macOS WKWebView UI\n(Static React + PDF.js)"] <-->|"Local HTTP + SSE\n+ HTTP 206 Range Streaming"| Rust["Compiled Rust Core\n(tao + wry + axum + rusqlite)"]
  Rust -->|"Multimodal Files API\n& Streaming Chat"| Gemini["Google Gemini API"]
  Rust -->|"OpenAI-Compatible\nLocal Inference"| Llama["Local llama.cpp\n(127.0.0.1:8080)"]
  Rust <--> Storage["~/Library/Application Support/Gemini Reader\n(SQLite DB, Files, .env.local)"]
  Rust <--> Bundle[".greader Portable Bundles\n(Document + Annotations + Chat)"]
```

**Memory Engineering Highlights:**
- Single shared `IntersectionObserver` (`300px` lookahead) renders only the active PDF page and its immediate neighbor, fully unmounting off-screen `<canvas>`, `<svg>`, and text layers and calling `page.cleanup()`.
- HTTP `206` byte-range streaming avoids loading entire multi-hundred-page PDFs into browser memory at once.
- Rust release profile compiled with `opt-level = "s"`, `lto = true`, `codegen-units = 1`, `panic = "abort"`, and `strip = true`.

---

## Build from Source

### Prerequisites
- **macOS 12+** with Xcode Command Line Tools (`xcode-select --install`)
- **Node.js 20+** and **npm**
- **Rust & Cargo** ([rustup.rs](https://rustup.rs/))

### Build Steps
```bash
git clone https://github.com/armanruet/Gemini-reader.git
cd Gemini-reader
npm install
npm run desktop:build
```

This exports the static UI (`out/`), compiles the stripped native Rust binary (`src-tauri/target/release/gemini-reader`), and bundles **`dist/mac-arm64/Gemini Reader.app`**.

To package a macOS-safe `.zip` for GitHub Releases (preserving executable permissions and bundle metadata):
```bash
ditto -c -k --sequesterRsrc --keepParent \
  "dist/mac-arm64/Gemini Reader.app" \
  "dist/Gemini-Reader-macOS-arm64.zip"
```

<details>
<summary><strong>Project Structure</strong></summary>

```text
Gemini-reader/
├── src/                  # Static React / Next.js UI, PDF.js viewer, annotations, chat panel
├── src-tauri/            # Compiled Rust macOS host (WKWebView, menus, Axum API, SQLite, DOCX/web ingest, .greader bundles)
├── scripts/              # macOS .app bundler, PDF.js worker copy, and .icns icon generator
├── build/                # Native macOS app icon assets (icon.png, icon.icns)
├── .env.example          # Optional local environment template
└── LICENSE               # MIT License
```

</details>

---

## Privacy & Local Storage

Everything stays on your Mac inside:
```text
~/Library/Application Support/Gemini Reader/
```
- **No telemetry, analytics, or third-party backend.**
- Network requests are sent **only** from your Mac to `generativelanguage.googleapis.com` (when using Gemini models), your local `llama.cpp` server, or public webpage URLs you explicitly open in the reader.

---

## License

Released under the [MIT License](./LICENSE).
