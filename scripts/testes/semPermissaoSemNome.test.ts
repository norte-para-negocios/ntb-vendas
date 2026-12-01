// Ticket 39 (migration 202, F-25): "sem_permissao" do cancelamento com senha não devolve nome nem cargo de quem é dono da senha.
// Rodar com: npx tsx --test scripts/testes/semPermissaoSemNome.test.ts
// O comportamento no banco é provado por scripts/testes-sql/sem_permissao_sem_nome_203.sql; aqui só travamos a migration, a volta atrás e o app.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ler = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
const mig = ler('supabase/migrations/202_sem_permissao_sem_nome.sql');
const volta = ler('supabase/rollbacks/202_voltar.sql');
const api = ler('lib/api.ts');
// só linhas de código (comentário pode citar nome e cargo)
const codigo = (sql: string) => sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');

test('202: sem_permissao não devolve name nem role nas duas funções', () => {
  const linhas = codigo(mig).split('\n').filter((l) => l.includes("'sem_permissao'"));
  assert.equal(linhas.length, 2, 'cancelar_itens_v3 e cancel_order_items_autorizado_secure');
  for (const l of linhas) assert.doesNotMatch(l, /'name'|'role'|v_nome|v_role/, l.trim());
  assert.match(mig, /function public\.cancelar_itens_v3\(/i);
  assert.match(mig, /function public\.cancel_order_items_autorizado_secure\(/i);
});

test('202: a resposta de sucesso segue com nome e cargo (a tela mostra "autorizado por")', () => {
  assert.equal((codigo(mig).match(/'success', true, 'user_id', v_uid, 'name', v_nome, 'role', v_role/g) ?? []).length, 2);
});

test('202: volta atrás devolve as duas funções com nome e cargo', () => {
  const linhas = codigo(volta).split('\n').filter((l) => l.includes("'sem_permissao'"));
  assert.equal(linhas.length, 2);
  for (const l of linhas) assert.match(l, /'name', v_nome, 'role', v_role/);
});

test('app: o aviso de sem_permissao não depende do nome que o servidor devolvia', () => {
  const trecho = api.split("case 'sem_permissao':")[1]?.split('\n')[0] ?? '';
  assert.doesNotMatch(trecho, /r\.name/);
  assert.match(trecho, /Essa pessoa não pode cancelar/);
});
