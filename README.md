# Gemini Reader

An ultra-lightweight native macOS desktop reader for **PDFs**, **DOCX**, **Markdown**, and **public webpages**, powered by **macOS `WKWebView` + a compiled Rust backend** (`src-tauri/`), **Google Gemini API**, and **local `llama.cpp` models**.

---

## Highlights

- **Ultra-Low Memory Footprint (~12 MB App Bundle / ~11–13 MB Rust Core RSS):**
  - Zero Electron, zero bundled Chromium, zero Node.js runtime, and zero Next.js server in production.
  - Uses macOS's shared system **WebKit (`WKWebView`)** + a compiled **Rust** (`axum` + `rusqlite` + `reqwest`) backend.
  - Single shared `IntersectionObserver` (`300px` window) renders only the visible PDF page + 1 immediate neighbor at `1.8x` Balanced Retina DPI, completely unmounting off-screen `<canvas>`, `<svg>`, and text-layer DOM nodes and calling `page.cleanup()`.
  - HTTP `206` byte-range PDF streaming and on-demand PDF text extraction (runs only when chatting with a local `llama.cpp` model).
- **Multimodal Gemini + Local `llama.cpp`:**
  - Native **Gemini Files API** multimodal PDF vision (reads charts, tables, diagrams, and equations directly).
  - **Snip-to-Ask (`S`)** to crop any region of a page and ask about figures or formulas.
  - Inline **Explain / Simplify / Define** selection popovers—automatically routed to your active model (Gemini or local `llama.cpp`).
  - Clickable `[p. X]` page citations in chat responses.
  - Out-of-the-box local **`llama.cpp` (`llama-server`)** support (`http://127.0.0.1:8080`) for 100% offline/private reading.
- **Rich Reading & Annotation Experience:**
  - **Multi-Format & In-Place Link Browsing:** Read PDFs, DOCX (with embedded images), Markdown + KaTeX math, and public webpages. Clicking links opens them **in-place** inside the same reader view with `← Back to Original` and scroll position restoration.
  - **Visual Annotations & Trackpad Pinch-to-Zoom:** Smooth macOS trackpad pinch-to-zoom, plus persistent highlights (`H`), underlines (`U`), rectangles, circles, and arrows in 4 colors.
  - **Immersive Reading Mode (`I`):** 4 reading themes (*Paper*, *Sepia*, *Night*, *Contrast*), adjustable typography, resizable/collapsible sidebars, and **Paragraph Focus (`j` / `k`)**.
  - **Portable Bundles (`.greader`):** Save (`⌘S`) and reopen (`⌘O`, drag-and-drop, or Finder double-click) single-file `.greader` bundles containing the original document, all visual annotations, and full chat history.
  - **Spend Guardrail & Live Memory Meter:** Built-in monthly EUR API spend tracker (default €3.00 notification threshold) + live `WebKit + Rust Core` RAM meter in **Settings (`⌘,`)**.

---

## Download & Install (macOS)

> **System Requirements:** macOS 12.0 (Monterey) or later on **Apple Silicon (`arm64` — M1 / M2 / M3 / M4)**.

1. Go to the [**Releases**](../../releases) page and download the latest `Gemini-Reader-v*-macOS-arm64.zip`.
2. Unzip the archive and drag **`Gemini Reader.app`** into your **`/Applications`** folder.
3. **First-Launch Gatekeeper Note (Unsigned Open-Source App):**
   Because this app is distributed for free without an Apple Developer ID notarization certificate, macOS Gatekeeper may show an *"unverified developer"* or *"app is damaged"* prompt when downloaded from a browser. Run this command once in **Terminal** to clear the download quarantine flag:
   ```bash
   xattr -cr "/Applications/Gemini Reader.app"
   ```
   *(Alternatively, Control-click / Right-click `Gemini Reader.app` → **Open**, or allow it in **System Settings → Privacy & Security → Open Anyway**.)*
4. Launch **Gemini Reader**, press **`⌘,`** (or click the gear icon) to open **Settings**, and configure your AI provider:
   - **Google Gemini API:** Paste your API key from [Google AI Studio](https://aistudio.google.com/api-keys) (stored locally on your Mac in `~/Library/Application Support/Gemini Reader/`).
   - **Local `llama.cpp` (Optional):** Start `llama-server` locally (default `http://127.0.0.1:8080`) and select any detected `llama.cpp` model from the model dropdown in the chat header.

---

## Keyboard Shortcuts

| Shortcut | Action |
| :--- | :--- |
| `⌘O` | Open a `.greader` portable bundle |
| `⌘S` | Save current document + annotations + chat as a `.greader` bundle |
| `⌘,` | Open Settings (API key, `llama.cpp` URL, EUR budget alert, live RAM meter) |
| `H` / `U` | Toggle Highlight / Underline annotation tool (on PDFs) |
| `S` | Snip-to-Ask region selection tool |
| `I` | Toggle Immersive Reading Mode |
| `j` / `k` | Next / Previous paragraph in Paragraph Focus mode |
| `Trackpad Pinch` or `⌘+` / `⌘-` | Smooth zoom in / zoom out |

---

## Build from Source

### Prerequisites
- **macOS 12+** (Xcode Command Line Tools: `xcode-select --install`)
- **Node.js 20+** and **npm**
- **Rust & Cargo** ([rustup.rs](https://rustup.rs/))

### 1. Install Dependencies
```bash
git clone https://github.com/armanruet/Gemini-reader.git
cd Gemini-reader
npm install
```

### 2. Build the Native macOS `.app` Bundle
```bash
npm run desktop:build
```
This exports the static frontend (`out/`), compiles the stripped native Rust binary (`src-tauri/target/release/gemini-reader`), and packages **`dist/mac-arm64/Gemini Reader.app`**.

To package a distributable `.zip` for macOS Releases (preserving executable permissions and bundle metadata):
```bash
ditto -c -k --sequesterRsrc --keepParent \
  "dist/mac-arm64/Gemini Reader.app" \
  "dist/Gemini-Reader-macOS-arm64.zip"
```

---

## Privacy & Local Storage

All documents, annotations, chat histories, usage counters, and your `.env.local` API key stay locally on your Mac inside:
```text
~/Library/Application Support/Gemini Reader/
```
No telemetry or analytics servers exist—network requests are made exclusively from your Mac to `generativelanguage.googleapis.com` (when using Gemini models), your configured local `llama.cpp` endpoint, or public webpage URLs you explicitly open in the reader.

---

## License

Released under the [MIT License](./LICENSE).
