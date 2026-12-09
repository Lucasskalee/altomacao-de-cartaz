import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

// Suíte de regressão com renderização REAL de pixels (canvas Skia via
// @napi-rs/canvas). Separada da suíte oficial (scripts/test.mjs) porque o
// módulo nativo não pode ser embutido no bundle: ele fica external e o
// bundle roda de um diretório temporário DENTRO do repo, para a resolução
// de módulos enxergar o node_modules do projeto.
const directory = await mkdtemp(join(process.cwd(), '.pixel-test-'));
try {
  const outfile = join(directory, 'pixel.test.cjs');
  await build({
    entryPoints: ['tests/pixelRegression.test.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile,
    external: ['@napi-rs/canvas'],
  });
  const result = spawnSync(process.execPath, ['--test', outfile], { stdio: 'inherit' });
  process.exitCode = result.status ?? 1;
} finally {
  await rm(directory, { recursive: true, force: true });
}
