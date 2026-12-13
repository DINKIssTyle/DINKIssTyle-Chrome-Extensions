import { cp, mkdir, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import './check.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = resolve(root, 'dist/DAMOANG-Sori');
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
for (const path of [
  'manifest.json', 'background.js', 'content', 'icons', 'lib', 'options',
  'shared', 'sidepanel', 'vendor', 'README.md', 'Phonon-CC-BY-NC-4.0.txt'
]) {
  await cp(resolve(root, path), resolve(output, path), { recursive: true });
}
console.log(`Chrome에서 압축해제된 확장 프로그램으로 로드할 폴더: ${output}`);
