// rodar com: npx tsx scripts/testes/exigirPassouTag.test.ts
// Achado 2 da revisão: o deploy do web só sobe commit com a tag passou/<commit> e a primeira tag impede que a base da conferência
// caia em origin/main (o que faria a migration 213 sumir da conferência depois do merge). Repositórios descartáveis, sem rede e sem servidor.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const EXIGIR = join(resolve(__dirname, '../..'), 'scripts/exigir-passou.sh');

function repoDescartavel() {
  const d = mkdtempSync(join(tmpdir(), 'exigir-tag-'));
  const repo = join(d, 'repo'); mkdirSync(join(repo, 'supabase/migrations'), { recursive: true });
  const passou = join(d, 'passou'); mkdirSync(passou);
  const g = (...a: string[]) => {
    const r = spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...a], { encoding: 'utf8' });
    return r.stdout.trim() + (r.status === 0 ? '' : `\n[git ${a.join(' ')} falhou: ${r.stderr}]`);
  };
  const commitar = (arq: string, conteudo: string, msg: string) => { writeFileSync(join(repo, arq), conteudo); g('add', '.'); g('commit', '-qm', msg); return g('rev-parse', 'HEAD'); };
  const env = { ...process.env, PASSOU_REPO: repo, PASSOU_DIR: passou } as NodeJS.ProcessEnv;
  const exigir = (...args: string[]) => spawnSync('bash', [EXIGIR, ...args], { env, encoding: 'utf8', timeout: 30000 });
  const reciboDeploy = (commit: string) => writeFileSync(join(passou, `deploy-${commit}.passou.json`), JSON.stringify({ tipo: 'deploy', commit, passou: true, parcial: false }));
  const reciboMigration = (arq: string, conteudo: string) => {
    const h = createHash('sha256').update(conteudo).digest('hex');
    writeFileSync(join(passou, `migration-${arq}-${h.slice(0, 12)}.passou.json`), JSON.stringify({ tipo: 'migration', arquivo: arq, sha256: h, passou: true, aplicada: true, ensaio: false }));
  };
  g('init', '-q', '-b', 'main');
  return { g, commitar, exigir, reciboDeploy, reciboMigration };
}

// 1) --tag: commit sem tag é recusado; com a tag passa (leve ou anotada)
{
  const r = repoDescartavel();
  const c0 = r.commitar('a.txt', 'a', 'web em produção');
  const sem = r.exigir('--commit', c0, '--tag');
  assert.equal(sem.status, 1, sem.stdout + sem.stderr);
  assert.match(sem.stdout, /sem PASSOU/);
  r.g('tag', `passou/${c0}`, c0);
  const com = r.exigir('--commit', c0, '--tag');
  assert.equal(com.status, 0, com.stdout + com.stderr);
  const c1 = r.commitar('b.txt', 'b', 'outro commit');
  assert.equal(r.exigir('--commit', c1, '--tag').status, 1, 'tag de outro commit não vale para este');
  r.g('tag', '-a', `passou/${c1}`, '-m', 'anotada', c1);
  assert.equal(r.exigir('--commit', c1, '--tag').status, 0, 'tag anotada também vale');
  console.log('exigir-passou --tag: sem tag recusa, com tag passa: ok');
}

// 2) --tag: a tag passou/<sha> que aponta para OUTRO commit não vale (nome enganoso)
{
  const r = repoDescartavel();
  const c0 = r.commitar('a.txt', 'a', 'um');
  const c1 = r.commitar('b.txt', 'b', 'dois');
  r.g('tag', `passou/${c1}`, c0); // o nome diz c1, mas aponta para c0
  const x = r.exigir('--commit', c1, '--tag');
  assert.equal(x.status, 1, x.stdout + x.stderr);
  assert.match(x.stdout, /aponta para outro commit/);
  console.log('exigir-passou --tag: tag que aponta para outro commit recusada: ok');
}

// 3) sem nenhuma tag passou/* e sem --base: NÃO cai em origin/main (a migration nova sumiria da conferência); exige a tag inicial
{
  const r = repoDescartavel();
  const c0 = r.commitar('supabase/migrations/212_base.sql', 'select 212;', 'web em produção');
  const c1 = r.commitar('supabase/migrations/213_nova.sql', 'select 213;', 'migration nova');
  r.g('update-ref', 'refs/remotes/origin/main', c1); // a migration já está em origin/main
  r.reciboDeploy(c1);
  const x = r.exigir('--commit', c1);
  assert.equal(x.status, 1, x.stdout + x.stderr);
  assert.match(x.stdout, /nenhuma tag passou\/\*/);
  assert.ok(!/ok {2}213_nova/.test(x.stdout), 'não pode passar nem aprovar a 213 sem recibo');
  // com --base explícito (a escolha é de quem roda) a conferência existe e acusa a 213
  const b = r.exigir('--commit', c1, '--base', c0);
  assert.equal(b.status, 1); assert.match(b.stdout, /FALTA recibo PASSOU com aplicada=true de 213_nova\.sql/);
  console.log('exigir-passou: sem tag inicial não usa origin/main como base: ok');
}

// 4) o cenário real: tag passou/<commit no web hoje> + merge da branch com a 213 em origin/main => a 213 continua "sem recibo"
{
  const r = repoDescartavel();
  const web = r.commitar('supabase/migrations/212_base.sql', 'select 212;', 'commit que está no web hoje (8755e37)');
  r.g('tag', '-a', `passou/${web}`, '-m', 'bootstrap', web);
  r.g('checkout', '-q', '-b', 'feat/portao');
  const mig = 'select 213;';
  r.commitar('supabase/migrations/213_chave.sql', mig, 'migration 213');
  const topo = r.commitar('lib.txt', 'x', 'código do portão');
  r.g('checkout', '-q', 'main');
  r.g('merge', '--no-ff', '-q', '-m', 'merge do PR', 'feat/portao');
  const merge = r.g('rev-parse', 'HEAD');
  assert.notEqual(merge, topo);
  r.g('update-ref', 'refs/remotes/origin/main', merge); // depois do merge a 213 está dentro de origin/main
  r.reciboDeploy(merge);
  const depois = r.exigir('--commit', merge);
  assert.equal(depois.status, 1, depois.stdout + depois.stderr);
  assert.match(depois.stdout, /FALTA recibo PASSOU com aplicada=true de 213_chave\.sql/, 'a 213 aparece como sem recibo depois do merge');
  assert.ok(!/ok {2}213_chave/.test(depois.stdout));
  // sem a tag inicial o resultado seria diferente: a base ficaria em origin/main (que já tem a 213) e a conferência sumiria
  r.g('tag', '-d', `passou/${web}`);
  const semTag = r.exigir('--commit', merge, '--base', 'origin/main');
  assert.equal(semTag.status, 0, 'prova do risco: com base origin/main a 213 passaria sem recibo');
  // publicada a 213 (recibo aplicada=true), a conferência passa e a tag nova do merge vira a próxima base
  r.g('tag', '-a', `passou/${web}`, '-m', 'bootstrap', web);
  r.reciboMigration('213_chave.sql', mig);
  assert.equal(r.exigir('--commit', merge, '--criar-tag').status, 0);
  assert.equal(r.exigir('--commit', merge, '--tag').status, 0);
  console.log('exigir-passou: depois do merge a 213 continua sem recibo (base = tag inicial): ok');
}
console.log('exigirPassouTag: ok');
