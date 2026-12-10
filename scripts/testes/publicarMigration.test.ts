// rodar com: npx tsx scripts/testes/publicarMigration.test.ts
// Prova o caminho único de migration (scripts/publicar-migration.sh) e o checador do deploy (scripts/exigir-passou.sh).
// Tudo em --ensaio com comandos falsos: nenhum banco, nenhuma produção, nenhum ssh.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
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
  const versoes = join(d, 'versoes-em-loja.json');
  const gravarVersoes = (o: unknown) => writeFileSync(versoes, JSON.stringify(o));
  gravarVersoes({ geradoEm: new Date().toISOString(), fonte: 'app_instances', versoes: [{ platform: 'windows', app_version: '1.2.121', loja: 'Joy' }] });
  // banco de prova falso: backup da produção de 9 h atrás (o real vem de e2e/contrato/banco.sh instantaneo)
  const instJson = join(d, 'instantaneo.json');
  const gravarInstantaneo = (o: unknown) => writeFileSync(instJson, JSON.stringify(o));
  const horasAtras = (h: number) => new Date(Date.now() - h * 3600e3).toISOString();
  gravarInstantaneo({ origem: 'produção', backup_nome: 'vendas-2026-12-09.dump', backup_data: horasAtras(9), backup_bytes: 100 });
  const env = {
    ...process.env,
    PUBLICAR_INSTANTANEO_CMD: `cat ${instJson}`,
    PUBLICAR_VERSOES_ARQ: versoes,
    PUBLICAR_MIGRATIONS_DIR: migs, PASSOU_DIR: passou, PUBLICAR_BACKUP_DIR: backups,
    PUBLICAR_PORTAO_CMD: `bash ${join(d, 'portao.sh')}`, PUBLICAR_FUNCOES_CMD: `bash ${join(d, 'funcoes.sh')}`,
    PUBLICAR_BACKUP_CMD: `bash ${join(d, 'backup.sh')}`, PUBLICAR_APLICAR_CMD: `bash ${join(d, 'aplicar.sh')}`,
  } as NodeJS.ProcessEnv;
  const lido = () => (existsSync(log) ? readFileSync(log, 'utf8') : '');
  return { d, migs, passou, backups, env, lido, versoes, gravarVersoes, gravarInstantaneo, horasAtras, instJson };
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
  // achado 1: cancelar na confirmação NÃO deixa recibo nenhum (nem "passou" sem aplicar)
  assert.ok(!existsSync(c.passou) || readdirSync(c.passou, { recursive: true }).filter((f) => String(f).endsWith('.passou.json')).length === 0, 'cancelado: sem recibo');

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

  writeFileSync(join(c.passou, `migration-002_nova.sql-${h.slice(0, 12)}.passou.json`), JSON.stringify({ tipo: 'migration', arquivo: '002_nova.sql', sha256: h, passou: true, aplicada: true, ensaio: false }));
  const ok = rodar(EXIGIR, ['--commit', commit, '--base', 'HEAD~1'], envD);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);

  // modo tag (servidor): sem tag recusa; --criar-tag cria; com tag aceita
  const semTag = rodar(EXIGIR, ['--commit', commit, '--tag'], envD);
  assert.equal(semTag.status, 1);
  assert.equal(rodar(EXIGIR, ['--commit', commit, '--base', 'HEAD~1', '--criar-tag'], envD).status, 0);
  assert.equal(rodar(EXIGIR, ['--commit', commit, '--tag'], envD).status, 0, 'com a tag passou/<commit> o servidor aceita');
  console.log('exigir-passou: migration sem recibo recusada, tag do servidor: ok');
}

// 8) achado 5: a base é a última tag passou/* (não origin/main); depois do merge a migration continua exigindo recibo
{
  const c = cenario();
  const repo = join(c.d, 'repo5'); mkdirSync(join(repo, 'supabase/migrations'), { recursive: true });
  const g = (...a: string[]) => spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
  g('init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'supabase/migrations/001_base.sql'), 'select 1;'); g('add', '.'); g('commit', '-qm', 'base');
  const c1 = g('rev-parse', 'HEAD').stdout.trim();
  g('tag', `passou/${c1}`, c1);
  writeFileSync(join(repo, 'supabase/migrations/002_nova.sql'), 'select 2;'); g('add', '.'); g('commit', '-qm', 'nova');
  const c2 = g('rev-parse', 'HEAD').stdout.trim();
  g('update-ref', 'refs/remotes/origin/main', c2); // a migration já "entrou" em origin/main
  writeFileSync(join(repo, 'web.txt'), 'x'); g('add', '.'); g('commit', '-qm', 'depois do merge');
  const c3 = g('rev-parse', 'HEAD').stdout.trim();
  const envD = { ...c.env, PASSOU_REPO: repo } as NodeJS.ProcessEnv;
  mkdirSync(c.passou, { recursive: true });
  writeFileSync(join(c.passou, `deploy-${c3}.passou.json`), JSON.stringify({ tipo: 'deploy', commit: c3, passou: true, parcial: false }));
  const r = rodar(EXIGIR, ['--commit', c3], envD);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /002_nova\.sql/, 'a conferência não pode sumir depois do merge em origin/main');
  const h = createHash('sha256').update('select 2;').digest('hex');
  writeFileSync(join(c.passou, `migration-002_nova.sql-${h.slice(0, 12)}.passou.json`), JSON.stringify({ tipo: 'migration', arquivo: '002_nova.sql', sha256: h, passou: true, aplicada: true, ensaio: false }));
  assert.equal(rodar(EXIGIR, ['--commit', c3], envD).status, 0);
  console.log('exigir-passou: base = última tag passou/*: ok');
}

// 9) achado 8: argumentos sem valor ou malformados não travam; falha ao criar a tag é erro
{
  const c = cenario();
  const commit = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: RAIZ, encoding: 'utf8' }).stdout.trim();
  for (const args of [['--commit'], ['--base'], ['--commit', 'abc'], ['--commit', 'G'.repeat(40)], ['--commit', commit.toUpperCase()], ['--base', '--tag'], ['--base', '']]) {
    const r = spawnSync('bash', [EXIGIR, ...args], { env: c.env, encoding: 'utf8', timeout: 20000 });
    assert.equal(r.status, 2, `${JSON.stringify(args)}: ${r.stdout}${r.stderr}`);
  }
  const repo = join(c.d, 'repo8'); mkdirSync(join(repo, 'supabase/migrations'), { recursive: true });
  const g = (...a: string[]) => spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
  g('init', '-q', '-b', 'main'); writeFileSync(join(repo, 'a.txt'), 'a'); g('add', '.'); g('commit', '-qm', 'a');
  const cm = g('rev-parse', 'HEAD').stdout.trim();
  mkdirSync(c.passou, { recursive: true });
  writeFileSync(join(c.passou, `deploy-${cm}.passou.json`), JSON.stringify({ tipo: 'deploy', commit: cm, passou: true, parcial: false }));
  const envD = { ...c.env, PASSOU_REPO: repo } as NodeJS.ProcessEnv;
  writeFileSync(join(repo, '.git/refs/tags/passou'), 'obstrui o nome passou/<sha>'); // o git não consegue criar passou/<sha>
  const falha = rodar(EXIGIR, ['--commit', cm, '--base', cm, '--criar-tag'], envD);
  assert.equal(falha.status, 1, falha.stdout + falha.stderr);
  assert.match(falha.stdout, /não consegui criar a tag/);
  assert.ok(!/Tag passou.*criada/.test(falha.stdout), 'não pode dizer que criou');
  console.log('exigir-passou: argumentos e falha da tag: ok');
}

// 10) achado 3: arquivo de versões em loja precisa de geradoEm recente e fonte real; "simulada" é recusada na publicação
{
  const base = { geradoEm: new Date().toISOString(), fonte: 'app_instances', versoes: [{ platform: 'windows', app_version: '1.2.121', loja: 'Joy' }] };
  const casos: [string, unknown][] = [
    ['simulada', { ...base, fonte: 'simulada' }],
    ['sem fonte', { geradoEm: base.geradoEm, versoes: base.versoes }],
    ['velho (25h)', { ...base, geradoEm: new Date(Date.now() - 25 * 3600e3).toISOString() }],
    ['sem geradoEm', { fonte: 'app_instances', versoes: base.versoes }],
    ['no futuro', { ...base, geradoEm: new Date(Date.now() + 3600e3).toISOString() }],
    ['formato antigo (lista)', base.versoes],
    ['lista vazia', { ...base, versoes: [] }],
  ];
  for (const [nome, conteudo] of casos) {
    const c = cenario(); c.gravarVersoes(conteudo);
    const r = rodar(PUBLICAR, ['--ensaio', '213_compativel.sql'], c.env, '213\n');
    assert.equal(r.status, 2, `${nome}: ${r.stdout}${r.stderr}`);
    assert.equal(c.lido(), '', `${nome}: nada roda`);
  }
  const c = cenario(); rmSync(c.versoes);
  const sem = rodar(PUBLICAR, ['--ensaio', '213_compativel.sql'], c.env, '213\n');
  assert.equal(sem.status, 2, 'sem o arquivo: recusado'); assert.equal(c.lido(), '');
  // o arquivo oficial do repositório hoje é simulado: a publicação (sem o override) o recusa
  const cc = cenario(); const env2 = { ...cc.env }; delete env2.PUBLICAR_VERSOES_ARQ;
  const oficial = rodar(PUBLICAR, ['--ensaio', '213_compativel.sql'], env2, '213\n');
  assert.equal(oficial.status, 2, oficial.stdout + oficial.stderr); assert.match(oficial.stdout, /simulada/);
  console.log('publicar: lista de versões em loja exigida e recente: ok');
}

// 11) achado L3/L7: PSQL só com --ensaio; host do ssh validado (nada chega a rodar)
{
  const c = cenario();
  const comPsql = rodar(PUBLICAR, ['213_chave_por_loja_exigir_app_novo.sql'], { ...process.env, PSQL: '/bin/echo' } as NodeJS.ProcessEnv, '');
  assert.equal(comPsql.status, 2, comPsql.stdout); assert.match(comPsql.stdout, /PSQL/);
  for (const host of ['-oProxyCommand=touch /tmp/x', 'a b', 'host;rm', '$(id)', '']) {
    const r = rodar(PUBLICAR, ['--ensaio', '213_compativel.sql'], { ...c.env, PUBLICAR_SSH_HOST: host === '' ? ' ' : host } as NodeJS.ProcessEnv, '213\n');
    assert.equal(r.status, 2, `${host}: ${r.stdout}${r.stderr}`); assert.match(r.stdout, /PUBLICAR_SSH_HOST/);
  }
  const bom = rodar(PUBLICAR, ['--ensaio', '213_compativel.sql'], { ...c.env, PUBLICAR_SSH_HOST: 'root@185.193.66.240' } as NodeJS.ProcessEnv, '213\n');
  assert.equal(bom.status, 0, bom.stdout + bom.stderr);
  // ensaio aceita PSQL (dublê)
  const ens = rodar(PUBLICAR, ['--ensaio', '213_compativel.sql'], { ...c.env, PSQL: '/bin/echo' } as NodeJS.ProcessEnv, '213\n');
  assert.equal(ens.status, 0, ens.stdout + ens.stderr);
  console.log('publicar: PSQL só no ensaio e host do ssh validado: ok');
}

// 12) achado L4: HEAD precisa estar em origin/main; sha256 refeito antes de aplicar
{
  const c = cenario();
  const fora = rodar(PUBLICAR, ['--ensaio', '213_compativel.sql'], { ...c.env, PUBLICAR_MAIN_REF: 'refs/nao/existe' } as NodeJS.ProcessEnv, '213\n');
  assert.equal(fora.status, 2, fora.stdout + fora.stderr); assert.equal(c.lido(), '');
  const orfao = spawnSync('git', ['-C', RAIZ, 'commit-tree', 'HEAD^{tree}', '-m', 'orfao'], { encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).stdout.trim();
  const naoAncestral = rodar(PUBLICAR, ['--ensaio', '213_compativel.sql'], { ...c.env, PUBLICAR_MAIN_REF: orfao } as NodeJS.ProcessEnv, '213\n');
  assert.equal(naoAncestral.status, 2, naoAncestral.stdout + naoAncestral.stderr); assert.match(naoAncestral.stdout, /origin\/main/); assert.equal(c.lido(), '');
  const dentro = rodar(PUBLICAR, ['--ensaio', '213_compativel.sql'], { ...c.env, PUBLICAR_MAIN_REF: 'HEAD' } as NodeJS.ProcessEnv, '213\n');
  assert.equal(dentro.status, 0, dentro.stdout + dentro.stderr);

  // a migration muda depois do portão (durante o backup): a confirmação é recusada e nada é aplicado
  const c2 = cenario();
  writeFileSync(join(c2.d, 'backup.sh'), `echo "backup" >> "${c2.d}/log.txt"\necho "dump falso" > "$BACKUP_ARQ"\necho "-- trocada" >> "${join(c2.migs, '213_compativel.sql')}"\n`);
  const r = rodar(PUBLICAR, ['--ensaio', '213_compativel.sql'], c2.env, '213\n');
  assert.equal(r.status, 1, r.stdout + r.stderr); assert.match(r.stdout, /mudou/);
  assert.ok(!c2.lido().includes('aplicar'), 'não aplica migration trocada no meio do caminho');
  assert.ok(!existsSync(c2.passou) || readdirSync(c2.passou, { recursive: true }).filter((f) => String(f).endsWith('.passou.json')).length === 0, 'sem recibo');
  console.log('publicar: HEAD em origin/main e sha256 refeito antes de aplicar: ok');
}

// 13) achado 1 da revisão 2: o banco de prova tem de ser o backup da PRODUÇÃO de no máximo 24 h; a data/origem do backup vai para o recibo
{
  const roda = (c: ReturnType<typeof cenario>) => rodar(PUBLICAR, ['--ensaio', '213_compativel.sql'], c.env, '213\n');
  const semNada = (c: ReturnType<typeof cenario>) => { assert.equal(c.lido(), '', 'recusou antes de rodar o portão'); assert.ok(!existsSync(c.passou) || readdirSync(c.passou, { recursive: true }).length === 0, 'sem recibo'); };

  const velho = cenario(); velho.gravarInstantaneo({ origem: 'produção', backup_nome: 'vendas-2026-12-07.dump', backup_data: velho.horasAtras(30) });
  const rv = roda(velho); assert.equal(rv.status, 2, rv.stdout + rv.stderr); assert.match(rv.stdout + rv.stderr, /velho.*30 h/); semNada(velho);

  const simulado = cenario(); simulado.gravarInstantaneo({ origem: 'simulada', backup_nome: 'x.dump', backup_data: simulado.horasAtras(1) });
  const rs = roda(simulado); assert.equal(rs.status, 2, rs.stdout + rs.stderr); assert.match(rs.stdout + rs.stderr, /não a produção/); semNada(simulado);

  const sem = cenario(); writeFileSync(sem.instJson, '');
  const rn = roda(sem); assert.equal(rn.status, 2, rn.stdout + rn.stderr); assert.match(rn.stdout + rn.stderr, /sem registro de origem/); semNada(sem);

  const semComando = cenario(); semComando.env.PUBLICAR_INSTANTANEO_CMD = 'exit 1';
  const rc = roda(semComando); assert.equal(rc.status, 2, rc.stdout + rc.stderr); semNada(semComando);

  // PUBLICAR_INSTANTANEO_CMD só vale no ensaio
  const real = cenario();
  const rr = spawnSync('bash', [PUBLICAR, '213_compativel.sql'], { env: real.env, input: '', encoding: 'utf8' });
  assert.equal(rr.status, 2); assert.match(rr.stdout, /PUBLICAR_.*só vale com --ensaio/);

  const bom = cenario(); const ok = roda(bom);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr); assert.match(ok.stdout, /Prova\s*: contra o backup da produção vendas-2026-12-09\.dump/);
  const recs = readdirSync(join(bom.passou, 'ensaio')).filter((f) => f.startsWith('migration-'));
  const rec = JSON.parse(readFileSync(join(bom.passou, 'ensaio', recs[0]), 'utf8'));
  assert.equal(rec.backup_origem, 'produção'); assert.equal(rec.backup_nome, 'vendas-2026-12-09.dump'); assert.match(rec.backup_data, /^\d{4}-\d{2}-\d{2}T/);
  console.log('publicar: banco de prova velho, simulado ou sem registro recusa; recibo leva o backup usado: ok');
}
// 7) base comparada: o recibo grava base_comparada e a contagem de "já existentes"; relatório sem base_comparada (portão antigo) não vale
{
  const escreve = (c: ReturnType<typeof cenario>, relatorio: unknown) =>
    writeFileSync(join(c.d, 'portao.sh'), `echo "portao $MIGRATION_ARQ" >> "${join(c.d, 'log.txt')}"\ncat > "$RELATORIO" <<'JSON'\n${JSON.stringify(relatorio)}\nJSON\necho "PASSOU: igual à base"\n`);
  const bom = cenario();
  escreve(bom, { passou: true, instantaneo: { origem: 'produção', backup_nome: 'vendas-2026-12-09.dump', backup_data: bom.horasAtras(9) }, base_comparada: true, ja_existentes_total: 20 });
  const ok = rodar(PUBLICAR, ['--ensaio', '213_compativel.sql'], bom.env, '213\n');
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  const recs = readdirSync(join(bom.passou, 'ensaio')).filter((f) => f.startsWith('migration-'));
  const rec = JSON.parse(readFileSync(join(bom.passou, 'ensaio', recs[0]), 'utf8'));
  assert.equal(rec.base_comparada, true); assert.equal(rec.ja_existentes, 20); assert.equal(rec.backup_nome, 'vendas-2026-12-09.dump');

  const velho = cenario();
  escreve(velho, { passou: true, instantaneo: { origem: 'produção', backup_nome: 'vendas-2026-12-09.dump', backup_data: velho.horasAtras(9) } })
  const rv = rodar(PUBLICAR, ['--ensaio', '213_compativel.sql'], velho.env, '213\n');
  assert.equal(rv.status, 1, rv.stdout + rv.stderr); assert.match(rv.stdout, /base_comparada/);
  assert.ok(!velho.lido().includes('aplicar') && !velho.lido().includes('backup'), 'portão sem base não leva a backup nem a aplicar');
  console.log('publicar: recibo leva base_comparada e já existentes; portão sem base não vale: ok');
}
console.log('publicarMigration: ok');
