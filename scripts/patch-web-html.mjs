import fs from 'node:fs';
import path from 'node:path';

const VIEWPORT_META =
  '<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, shrink-to-fit=no, viewport-fit=cover" />';

const indexPath = path.resolve(process.cwd(), 'dist', 'index.html');
const html = fs.readFileSync(indexPath, 'utf8');

const patched = /<meta\s+name="viewport"[^>]*>/i.test(html)
  ? html.replace(/<meta\s+name="viewport"[^>]*>/i, VIEWPORT_META)
  : html.replace('</head>', `  ${VIEWPORT_META}\n</head>`);

fs.writeFileSync(indexPath, patched, 'utf8');
console.log('Patched dist/index.html viewport meta to prevent iOS Safari focus zoom.');
