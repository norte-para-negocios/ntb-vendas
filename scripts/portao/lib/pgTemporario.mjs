// Postgres descartável só para os testes do portão: initdb numa pasta temporária, escuta só em 127.0.0.1, porta livre.
// Nunca toca em outro banco. Devolve null quando não há binários do Postgres no computador (o teste então avisa e pula).
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import net from 'node:net';

const PASTAS_PG = ['/opt/homebrew/opt/postgresql@17/bin', '/opt/homebrew/opt/postgresql@16/bin', '/opt/homebrew/opt/postgresql@15/bin', '/usr/local/bin', '/usr/lib/postgresql/17/bin', '/usr/lib/postgresql/16/bin'];

export function acharBinarioPg(nome) {
  for (const p of (process.env.PATH || '').split(':').concat(PASTAS_PG)) {
    if (p && existsSync(join(p, nome))) return join(p, nome);
  }
  return null;
}

function portaLivre() {
  return new Promise((ok, erro) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); });
    s.on('error', erro);
  });
}

export async function subirPgTemporario() {
  const initdb = acharBinarioPg('initdb'); const pgCtl = acharBinarioPg('pg_ctl');
  if (!initdb || !pgCtl || !acharBinarioPg('psql')) return null;
  const dir = mkdtempSync(join(tmpdir(), 'portao-pg-'));
  const porta = await portaLivre();
  const env = { ...process.env, LC_ALL: 'en_US.UTF-8', LANG: 'en_US.UTF-8' };
  const r = spawnSync(initdb, ['-D', join(dir, 'dados'), '-U', 'postgres', '--auth=trust', '-E', 'UTF8', '--locale=en_US.UTF-8'], { env, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`initdb falhou: ${r.stderr}`);
  const s = spawnSync(pgCtl, ['-D', join(dir, 'dados'), '-o', `-p ${porta} -c listen_addresses=127.0.0.1 -c unix_socket_directories=${dir}`, '-l', join(dir, 'pg.log'), '-w', 'start'], { env, encoding: 'utf8' });
  if (s.status !== 0) throw new Error(`pg_ctl start falhou: ${s.stderr}`);
  const urlAdmin = `postgresql://postgres@127.0.0.1:${porta}/postgres`;
  return {
    urlAdmin,
    urlDe: (banco, usuario = 'postgres') => `postgresql://${usuario}@127.0.0.1:${porta}/${banco}`,
    parar() {
      spawnSync(pgCtl, ['-D', join(dir, 'dados'), '-m', 'immediate', '-w', 'stop'], { env, encoding: 'utf8' });
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
