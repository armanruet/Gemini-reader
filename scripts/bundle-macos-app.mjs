import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const binSrc = path.join(root, 'src-tauri', 'target', 'release', 'gemini-reader');
const uiSrc = path.join(root, 'out');
const iconSrc = path.join(root, 'build', 'icon.icns');

if (!fs.existsSync(binSrc)) {
  throw new Error(`Compiled binary not found at ${binSrc}`);
}
if (!fs.existsSync(uiSrc)) {
  throw new Error(`Static UI export not found at ${uiSrc}`);
}

const appDir = path.join(root, 'dist', 'mac-arm64', 'Gemini Reader.app');
const contentsDir = path.join(appDir, 'Contents');
const macosDir = path.join(contentsDir, 'MacOS');
const resourcesDir = path.join(contentsDir, 'Resources');

// Clean previous Electron .app completely
fs.rmSync(appDir, { recursive: true, force: true });
fs.mkdirSync(macosDir, { recursive: true });
fs.mkdirSync(resourcesDir, { recursive: true });

// 1. Copy compiled native Rust executable
const binDest = path.join(macosDir, 'Gemini Reader');
fs.copyFileSync(binSrc, binDest);
fs.chmodSync(binDest, 0o755);

// 2. Copy macOS .icns icon
if (fs.existsSync(iconSrc)) {
  fs.copyFileSync(iconSrc, path.join(resourcesDir, 'icon.icns'));
}

// 3. Copy static UI bundle (`out/` -> `Contents/Resources/ui`) and scrub build-machine paths
const uiDest = path.join(resourcesDir, 'ui');
fs.cpSync(uiSrc, uiDest, { recursive: true });

function scrubLocalPaths(dir) {
  const homeDir = process.env.HOME || '';
  const escapedHome = homeDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const escapedRoot = root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      scrubLocalPaths(full);
    } else if (entry.isFile() && /\.(?:js|mjs|html|json|css|txt)$/i.test(entry.name)) {
      const original = fs.readFileSync(full, 'utf8');
      let scrubbed = original.replace(new RegExp(escapedRoot, 'g'), '/app');
      if (homeDir) {
        scrubbed = scrubbed.replace(new RegExp(escapedHome, 'g'), '~');
      }
      if (scrubbed !== original) {
        fs.writeFileSync(full, scrubbed, 'utf8');
      }
    }
  }
}
scrubLocalPaths(uiDest);

// Remove any stale root-level artifacts in dist/ from older bundlers
const staleBuilderConfig = path.join(root, 'dist', 'builder-effective-config.yaml');
if (fs.existsSync(staleBuilderConfig)) {
  fs.rmSync(staleBuilderConfig, { force: true });
}

// 4. Write macOS Info.plist with HiDPI Retina & .greader file association
const infoPlist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleDisplayName</key>
  <string>Gemini Reader</string>
  <key>CFBundleExecutable</key>
  <string>Gemini Reader</string>
  <key>CFBundleIconFile</key>
  <string>icon.icns</string>
  <key>CFBundleIdentifier</key>
  <string>com.geminireader.app</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>Gemini Reader</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>0.2.1</string>
  <key>CFBundleVersion</key>
  <string>3</string>
  <key>LSApplicationCategoryType</key>
  <string>public.app-category.productivity</string>
  <key>LSMinimumSystemVersion</key>
  <string>12.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>NSSupportsAutomaticGraphicsSwitching</key>
  <true/>
  <key>CFBundleDocumentTypes</key>
  <array>
    <dict>
      <key>CFBundleTypeExtensions</key>
      <array>
        <string>greader</string>
      </array>
      <key>CFBundleTypeIconFile</key>
      <string>icon.icns</string>
      <key>CFBundleTypeName</key>
      <string>Gemini Reader Bundle</string>
      <key>CFBundleTypeRole</key>
      <string>Editor</string>
      <key>LSHandlerRank</key>
      <string>Owner</string>
    </dict>
  </array>
</dict>
</plist>
`;

fs.writeFileSync(path.join(contentsDir, 'Info.plist'), infoPlist, 'utf8');
console.log('Bundled lightweight native macOS app at:', appDir);
