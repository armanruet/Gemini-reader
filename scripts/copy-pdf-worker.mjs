import fs from 'node:fs';
import path from 'node:path';

const pdfjsRoot = path.join(process.cwd(), 'node_modules', 'pdfjs-dist');
const publicDir = path.join(process.cwd(), 'public');
const pdfjsPublicDir = path.join(publicDir, 'pdfjs');

const workerSrc = path.join(pdfjsRoot, 'build', 'pdf.worker.min.mjs');
const workerDest = path.join(publicDir, 'pdf.worker.min.mjs');

if (fs.existsSync(workerSrc)) {
  fs.mkdirSync(publicDir, { recursive: true });
  fs.copyFileSync(workerSrc, workerDest);
  console.log('Copied pdf.worker.min.mjs to public/');
} else {
  console.warn('Warning: pdf.worker.min.mjs not found at', workerSrc);
}

for (const dirName of ['cmaps', 'standard_fonts']) {
  const srcDir = path.join(pdfjsRoot, dirName);
  const destDir = path.join(pdfjsPublicDir, dirName);
  if (fs.existsSync(srcDir)) {
    fs.mkdirSync(pdfjsPublicDir, { recursive: true });
    fs.cpSync(srcDir, destDir, { recursive: true, force: true });
    console.log(`Copied ${dirName} to public/pdfjs/${dirName}`);
  }
}
