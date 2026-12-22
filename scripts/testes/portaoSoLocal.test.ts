// rodar com: npx tsx scripts/testes/portaoSoLocal.test.ts
// O portão nunca fala com a produção: sem ssh, e recusa .env.local que não aponte para 127.0.0.1 (21/12/2026: 4 usuários QA sobraram na produção).
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

async function main() {
  const { exigirBancoLocal } = await import('../e2e/lib/common.mjs' as string);
  for (const url of ['https://api-vendas.norteparanegocios.com.br', 'https://127.0.0.1.exemplo.com', 'http://185.193.66.240:54431', '', undefined])
    assert.throws(() => exigirBancoLocal({ NEXT_PUBLIC_SUPABASE_URL: url }), /RECUSADO/, String(url));
  exigirBancoLocal({ NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54431' });
  const fontes = ['scripts/e2e/portao-deploy.sh', 'scripts/e2e/fluxo-completo.mjs', ...readdirSync('scripts/e2e/lib').filter((f) => f.endsWith('.mjs')).map((f) => `scripts/e2e/lib/${f}`)];
  for (const f of fontes) assert.doesNotMatch(readFileSync(f, 'utf8'), /'ssh'|\bssh -|185\.193\.66\.240|notebook_contabo_key/, f);
  assert.match(readFileSync('scripts/e2e/lib/ambiente.mjs', 'utf8'), /this\.env = carregarEnv\(\);\s*exigirBancoLocal\(this\.env\);/);
  const sh = readFileSync('scripts/e2e/portao-deploy.sh', 'utf8');
  assert.ok(sh.indexOf('exigirBancoLocal') > 0 && sh.indexOf('exigirBancoLocal') < sh.indexOf('etapa "1.'));
  console.log('portaoSoLocal: ok');
}
main().catch((e) => { console.error(e); process.exit(1); });
