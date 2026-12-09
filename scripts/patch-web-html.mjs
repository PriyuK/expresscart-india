import fs from 'node:fs';
import path from 'node:path';

const VIEWPORT_META =
  '<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, shrink-to-fit=no, viewport-fit=cover" />';

// Folders to patch (default: dist). The staff app is built into dist/staff.
const dirs = process.argv.slice(2).length ? process.argv.slice(2) : ['dist'];

for (const dir of dirs) {
  const indexPath = path.resolve(process.cwd(), dir, 'index.html');
  const html = fs.readFileSync(indexPath, 'utf8');
  const patched = /<meta\s+name="viewport"[^>]*>/i.test(html)
    ? html.replace(/<meta\s+name="viewport"[^>]*>/i, VIEWPORT_META)
    : html.replace('</head>', `  ${VIEWPORT_META}\n</head>`);
  fs.writeFileSync(indexPath, patched, 'utf8');
  console.log(`Patched ${dir}/index.html viewport meta to prevent iOS Safari focus zoom.`);
}
