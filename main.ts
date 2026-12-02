// Ember Ridge Rush — entrypoint for the make.fun program/v1 harness.
// Writes game/, screenshots/ and dossier.json into the harness output dir.
// Standard library only; deterministic: two runs write identical bytes.
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-game.ts';

const repoRoot = dirname(fileURLToPath(import.meta.url));
const outDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';

function copyTree(src: string, dest: string): void {
  rmSync(dest, { recursive: true, force: true });
  cpSync(src, dest, { recursive: true });
}

mkdirSync(outDir, { recursive: true });
copyTree(join(repoRoot, 'game'), join(outDir, 'game'));
copyTree(join(repoRoot, 'screenshots'), join(outDir, 'screenshots'));

const dossier = buildDossier(outDir, {
  text_max_bytes: 163840,
  screenshots: { max: 4, max_bytes: 262144 },
  game_max_files: 993,
  game_max_bytes: 50331648,
  game_path_max_bytes: 1000,
});
if (dossier.length > 1.5 * 1024 * 1024) {
  throw new Error('main.ts: dossier.json over the 1.5 MiB gate cap: ' + dossier.length);
}
writeFileSync(join(outDir, 'dossier.json'), dossier);

if (!existsSync(join(outDir, 'game', 'index.html'))) {
  throw new Error('main.ts: game/index.html missing from output');
}
console.log('Ember Ridge Rush: wrote game/, screenshots/, dossier.json to ' + outDir);
