import { readFile, readdir, access } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve, relative } from 'node:path';
import { execFileSync } from 'node:child_process';

const root = fileURLToPath(new URL('../', import.meta.url));
const manifest = JSON.parse(await readFile(resolve(root, 'manifest.json'), 'utf8'));
const resources = [
  manifest.background.service_worker, manifest.side_panel.default_path,
  manifest.options_ui.page, ...Object.values(manifest.icons),
  ...Object.values(manifest.action.default_icon),
  ...manifest.content_scripts.flatMap(s => [...s.js, ...s.css])
];
for (const file of resources) await access(resolve(root, file));

let count = 0;
async function checkDirectory(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (['node_modules', 'dist', 'Ref', '.git'].includes(entry.name)) continue;
    const path = resolve(dir, entry.name);
    if (entry.isDirectory()) await checkDirectory(path);
    else if (/\.(?:js|mjs)$/.test(entry.name)) {
      try { execFileSync(process.execPath, ['--check', path], { stdio: 'pipe' }); }
      catch (err) { throw new Error(`${relative(root, path)}\n${err.stderr}`); }
      count++;
    }
    if (entry.isFile() && entry.name.endsWith('.html') && /^(options|sidepanel)[\\/]/.test(relative(root, path))) {
      const html = await readFile(path, 'utf8');
      for (const match of html.matchAll(/(?:src|href)=["']([^"']+)["']/g)) {
        if (/^(?:[a-z]+:|#|\/\/)/i.test(match[1])) continue;
        await access(resolve(dir, match[1]));
      }
    }
  }
}
await checkDirectory(root);
console.log(`Checked manifest/HTML resources and syntax of ${count} JavaScript files.`);
