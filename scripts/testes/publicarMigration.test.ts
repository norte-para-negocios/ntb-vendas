// rodar com: npx tsx scripts/testes/publicarMigration.test.ts
// Prova o caminho único de migration (scripts/publicar-migration.sh) e o checador do deploy (scripts/exigir-passou.sh).
// Tudo em --ensaio com comandos falsos: nenhum banco, nenhuma produção, nenhum ssh.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const RAIZ = resolve(__dirname, '../..');
const PUBLICAR = join(RAIZ, 'scripts/publicar-migration.sh');
const EXIGIR = join(RAIZ, 'scripts/exigir-passou.sh');

function cenario() {
  const d = mkdtempSync(join(tmpdir(), 'publicar-'));
  const migs = join(d, 'migrations'); mkdirSync(migs);
  const passou = join(d, 'passou'); const backups = join(d, 'backups'); const log = join(d, 'log.txt');
  writeFileSync(join(migs, '198_seguranca_prova_de_quem_chama.sql'), '-- a 198 original\nselect 198;\n');
  writeFileSync(join(migs, '213_compativel.sql'), '-- compatível\nselect 213;\n');
  // portão falso: reprova a 198, passa o resto
  writeFileSync(join(d, 'portao.sh'), `echo "portao $MIGRATION_ARQ" >> "${log}"\ncase "$MIGRATION_ARQ" in *198_*) echo "REPROVOU: app 1.2.121 quebrou"; exit 1;; esac\necho "PASSOU: 5/5 chamadas iguais"\n`);
  writeFileSync(join(d, 'funcoes.sh'), `echo "funcoes $MIGRATION_ARQ" >> "${log}"\necho "PASSOU: nenhuma função sumida"\n`);
  writeFileSync(join(d, 'backup.sh'), `echo "backup" >> "${log}"\necho "dump falso" > "$BACKUP_ARQ"\n`);
  writeFileSync(join(d, 'aplicar.sh'), `echo "aplicar $MIGRATION_ARQ" >> "${log}"\n`);
  const env = {
    ...process.env,
    PUBLICAR_MIGRATIONS_DIR: migs, PASSOU_DIR: passou, PUBLICAR_BACKUP_DIR: backups,
    PUBLICAR_PORTAO_CMD: `bash ${join(d, 'portao.sh')}`, PUBLICAR_FUNCOES_CMD: `bash ${join(d, 'funcoes.sh')}`,
    PUBLICAR_BACKUP_CMD: `bash ${join(d, 'backup.sh')}`, PUBLICAR_APLICAR_CMD: `bash ${join(d, 'aplicar.sh')}`,
  } as NodeJS.ProcessEnv;
  const lido = () => (existsSync(log) ? readFileSync(log, 'utf8') : '');
  return { d, migs, passou, backups, env, lido };
}
const rodar = (script: string, args: string[], env: NodeJS.ProcessEnv, input = '') =>
  spawnSync('bash', [script, ...args], { env, input, encoding: 'utf8' });
const sha = (f: string) => createHash('sha256').update(readFileSync(f)).digest('hex');

// 1) a 198 original é recusada antes de tocar o banco: sem backup, sem aplicar, sem recibo
{
  const c = cenario();
  const r = rodar(PUBLICAR, ['--ensaio', '198_seguranca_prova_de_quem_chama.sql'], c.env, '198\n');
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /REPROVOU/);
  assert.match(r.stdout, /NADA foi aplicado/);
  assert.ok(!c.lido().includes('backup'), 'não pode nem fazer backup');
  assert.ok(!c.lido().includes('aplicar'), 'não pode aplicar');
  assert.ok(!existsSync(c.passou) || readdirSync(c.passou).length === 0, 'sem recibo PASSOU');
  console.log('publicar: 198 recusada antes de tocar o banco: ok');
}

// 2) migration compatível: portão, backup, confirmação pedida (número errado cancela), número certo aplica e grava o recibo
{
  const c = cenario();
  const errado = rodar(PUBLICAR, ['--ensaio', '213_compativel.sql'], c.env, '999\n');
  assert.equal(errado.status, 3, errado.stdout + errado.stderr);
  assert.match(errado.stdout, /Digite o número da migration/);
  assert.ok(c.lido().includes('backup'), 'backup feito antes de pedir a confirmação');
  assert.ok(!c.lido().includes('aplicar'), 'número errado não aplica');

  const c2 = cenario();
  const ok = rodar(PUBLICAR, ['--ensaio', '213_compativel.sql'], c2.env, '213\n');
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  const ordem = c2.lido().trim().split('\n').map((l) => l.split(' ')[0]);
  assert.deepEqual(ordem, ['portao', 'funcoes', 'backup', 'aplicar'], 'ordem: portão, funções, backup, aplicar');
  const recibos = readdirSync(join(c2.passou, 'ensaio')).filter((f) => f.startsWith('migration-'));
  assert.equal(recibos.length, 1);
  const rec = JSON.parse(readFileSync(join(c2.passou, 'ensaio', recibos[0]), 'utf8'));
  assert.equal(rec.sha256, sha(join(c2.migs, '213_compativel.sql')));
  assert.equal(rec.passou, true); assert.equal(rec.aplicada, true); assert.equal(rec.ensaio, true);
  assert.match(rec.commit, /^[0-9a-f]{40}$/);
  assert.ok(readdirSync(c2.backups).length === 1, 'arquivo de backup existe');
  console.log('publicar: compatível passa com backup e confirmação: ok');
}

// 3) recusas de uso: duas migrations, curinga, .pendente, fora da pasta, sem ensaio com comando injetado
{
  const c = cenario();
  writeFileSync(join(c.migs, '160_revoga.pendente.sql'), 'select 1;');
  for (const args of [['--ensaio', '213_compativel.sql', '198_seguranca_prova_de_quem_chama.sql'], ['--ensaio', '2*.sql'], ['--ensaio', '160_revoga.pendente.sql'], ['--ensaio', '../x.sql'], ['--ensaio', 'nao_existe.sql'], ['--ensaio']]) {
    const r = rodar(PUBLICAR, args, c.env, '213\n');
    assert.equal(r.status, 2, `${args.join(' ')}: ${r.stdout}${r.stderr}`);
  }
  assert.equal(c.lido(), '', 'recusas de uso não rodam nada');
  const semEnsaio = rodar(PUBLICAR, ['213_compativel.sql'], c.env, '213\n');
  assert.equal(semEnsaio.status, 2, 'comando injetado sem --ensaio é recusado');
  assert.match(semEnsaio.stdout + semEnsaio.stderr, /--ensaio/);
  assert.equal(c.lido(), '');
  console.log('publicar: recusas de uso: ok');
}

// 4) portão que não diz PASSOU (mesmo com código 0) não vale
{
  const c = cenario();
  writeFileSync(join(c.d, 'portao.sh'), 'echo "tudo certo"; exit 0\n');
  const r = rodar(PUBLICAR, ['--ensaio', '213_compativel.sql'], c.env, '213\n');
  assert.equal(r.status, 1, r.stdout);
  assert.ok(!c.lido().includes('aplicar'));
  console.log('publicar: sem a palavra PASSOU não vale: ok');
}

// 5) ensaio sem comandos injetados nunca executa backup/aplicar de verdade
{
  const c = cenario();
  const env = { ...c.env }; delete env.PUBLICAR_BACKUP_CMD; delete env.PUBLICAR_APLICAR_CMD;
  const r = rodar(PUBLICAR, ['--ensaio', '213_compativel.sql'], env, '213\n');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /ENSAIO[\s\S]*não executado/);
  assert.ok(!/ssh|supabase_admin/.test(c.lido()));
  console.log('publicar: ensaio sem comandos não toca produção: ok');
}

// 6) deploy: recusa commit sem PASSOU; aceita com recibo do mesmo commit; recusa migration sem recibo (a base é o próprio commit: o teste não depende das migrations novas do repositório)
{
  const c = cenario();
  const commit = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: RAIZ, encoding: 'utf8' }).stdout.trim();
  const envD = { ...c.env, PASSOU_DIR: c.passou } as NodeJS.ProcessEnv;
  const sem = rodar(EXIGIR, ['--commit', commit, '--base', commit], envD);
  assert.equal(sem.status, 1, sem.stdout + sem.stderr);
  assert.match(sem.stdout + sem.stderr, /sem PASSOU/);

  mkdirSync(c.passou, { recursive: true });
  writeFileSync(join(c.passou, `deploy-${commit}.passou.json`), JSON.stringify({ tipo: 'deploy', commit, passou: true, parcial: false }));
  const com = rodar(EXIGIR, ['--commit', commit, '--base', commit], envD);
  assert.equal(com.status, 0, com.stdout + com.stderr);

  const outro = rodar(EXIGIR, ['--commit', 'a'.repeat(40), '--base', commit], envD);
  assert.equal(outro.status, 1, 'recibo de outro commit não vale');

  writeFileSync(join(c.passou, `deploy-${commit}.passou.json`), JSON.stringify({ tipo: 'deploy', commit, passou: true, parcial: true }));
  assert.equal(rodar(EXIGIR, ['--commit', commit, '--base', commit], envD).status, 1, 'execução parcial não vale');
  console.log('exigir-passou: deploy sem PASSOU recusado: ok');
}

// 7) deploy: migration nova no commit exige recibo dela (mesmo hash); recibo de ensaio não vale
{
  const c = cenario();
  const repo = join(c.d, 'repo'); mkdirSync(join(repo, 'supabase/migrations'), { recursive: true });
  const g = (...a: string[]) => spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
  g('init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'supabase/migrations/001_base.sql'), 'select 1;'); g('add', '.'); g('commit', '-qm', 'base');
  writeFileSync(join(repo, 'supabase/migrations/002_nova.sql'), 'select 2;'); g('add', '.'); g('commit', '-qm', 'nova');
  const commit = g('rev-parse', 'HEAD').stdout.trim();
  const envD = { ...c.env, PASSOU_REPO: repo } as NodeJS.ProcessEnv;
  mkdirSync(c.passou, { recursive: true });
  writeFileSync(join(c.passou, `deploy-${commit}.passou.json`), JSON.stringify({ tipo: 'deploy', commit, passou: true, parcial: false }));
  const h = createHash('sha256').update('select 2;').digest('hex');

  const semMig = rodar(EXIGIR, ['--commit', commit, '--base', 'HEAD~1'], envD);
  assert.equal(semMig.status, 1, semMig.stdout + semMig.stderr);
  assert.match(semMig.stdout + semMig.stderr, /002_nova\.sql/);

  mkdirSync(join(c.passou, 'ensaio'), { recursive: true });
  writeFileSync(join(c.passou, 'ensaio', `migration-002_nova.sql-${h.slice(0, 12)}.passou.json`), JSON.stringify({ tipo: 'migration', arquivo: '002_nova.sql', sha256: h, passou: true, ensaio: true }));
  assert.equal(rodar(EXIGIR, ['--commit', commit, '--base', 'HEAD~1'], envD).status, 1, 'recibo de ensaio não vale');

  writeFileSync(join(c.passou, `migration-002_nova.sql-${h.slice(0, 12)}.passou.json`), JSON.stringify({ tipo: 'migration', arquivo: '002_nova.sql', sha256: h, passou: true, ensaio: false }));
  const ok = rodar(EXIGIR, ['--commit', commit, '--base', 'HEAD~1'], envD);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);

  // modo tag (servidor): sem tag recusa; --criar-tag cria; com tag aceita
  const semTag = rodar(EXIGIR, ['--commit', commit, '--tag'], envD);
  assert.equal(semTag.status, 1);
  assert.equal(rodar(EXIGIR, ['--commit', commit, '--base', 'HEAD~1', '--criar-tag'], envD).status, 0);
  assert.equal(rodar(EXIGIR, ['--commit', commit, '--tag'], envD).status, 0, 'com a tag passou/<commit> o servidor aceita');
  console.log('exigir-passou: migration sem recibo recusada, tag do servidor: ok');
}
console.log('publicarMigration: ok');
