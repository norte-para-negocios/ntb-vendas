// Revisão do Vendas, C4 e A5 (migrations 205 e 206): dono/gerente só pelo dono; cargo só da lista.
// Rodar com: npx tsx --test scripts/testes/contasProtegidas.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ler = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
const m205 = ler('supabase/migrations/205_gerente_nao_mexe_no_dono.sql');
const m206 = ler('supabase/migrations/206_cargo_so_da_lista.sql');

test('205: alvo owner ou manager exige o dono da loja (ou Master)', () => {
  assert.match(m205, /if v_papel in \('owner', 'manager'\) then return public\._sessao_dono\(p_token, v_loja\); end if;/);
  assert.match(ler('supabase/rollbacks/205_voltar.sql'), /return public\._sessao_gestao\(p_token, v_loja, null\);/);
});

test('206: a lista de cargos cobre os cargos da tela, do convite e dos dados, e as duas funções a conferem', () => {
  for (const c of ['owner', 'manager', 'cashier', 'waiter', 'cook', 'attendant', 'kitchen', 'bar', 'open']) assert.match(m206, new RegExp(`'${c}'`), c);
  const criar = m206.split('create or replace function public.create_store_team_member_secure')[1].split('$$;')[0];
  assert.match(criar, /not _cargo_valido\(p_role\)/);
  const editar = m206.split('create or replace function public.update_store_user_secure')[1].split('$$;')[0];
  assert.match(editar, /not _cargo_valido\(p_updates->>'role'\)/);
});

test('206: _ator_dono só aceita Master e owner; o CHECK só nasce se os dados cumprem', () => {
  assert.match(m206, /_ator_master\(p_ator\) or p_ator->>'role' = 'owner'/);
  assert.doesNotMatch(m206.split('create or replace function public._ator_dono')[1].split('$$;')[0], /universal/);
  assert.match(m206, /if exists \(select 1 from public\.store_users where not public\._cargo_valido\(role\)\) then[\s\S]*?raise warning/);
});
