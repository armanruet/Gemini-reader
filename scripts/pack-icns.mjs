import fs from 'node:fs';
import path from 'node:path';

const iconsetDir = path.join(process.cwd(), 'build', 'icon.iconset');
const outIcns = path.join(process.cwd(), 'build', 'icon.icns');

const entries = [
  ['icp4', 'icon_16x16.png'],
  ['icp5', 'icon_32x32.png'],
  ['icp6', 'icon_32x32@2x.png'],
  ['ic07', 'icon_128x128.png'],
  ['ic08', 'icon_256x256.png'],
  ['ic09', 'icon_512x512.png'],
  ['ic10', 'icon_512x512@2x.png'],
  ['ic11', 'icon_16x16@2x.png'],
  ['ic12', 'icon_32x32@2x.png'],
  ['ic13', 'icon_128x128@2x.png'],
  ['ic14', 'icon_256x256@2x.png'],
];

const chunks = [];
for (const [type, fileName] of entries) {
  const filePath = path.join(iconsetDir, fileName);
  if (!fs.existsSync(filePath)) continue;
  const png = fs.readFileSync(filePath);
  const header = Buffer.alloc(8);
  header.write(type, 0, 4, 'ascii');
  header.writeUInt32BE(png.length + 8, 4);
  chunks.push(header, png);
}

const body = Buffer.concat(chunks);
const fileHeader = Buffer.alloc(8);
fileHeader.write('icns', 0, 4, 'ascii');
fileHeader.writeUInt32BE(body.length + 8, 4);

fs.writeFileSync(outIcns, Buffer.concat([fileHeader, body]));
fs.rmSync(iconsetDir, { recursive: true, force: true });
console.log('Created macOS icon at', outIcns);
