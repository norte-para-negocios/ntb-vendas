/* eslint-disable @typescript-eslint/no-explicit-any -- teste: o JSON do banco e as vendas de exemplo são montados à mão */
// rodar com: npx tsx --test scripts/testes/fechamentoComDesconto.test.ts
// Ticket 04 do desconto-gerente (15/12/2026): fetch_cash_shift_summary_secure (migration 214 revisada) com o desconto liberado pelo
// gerente e a cortesia com quem liberou. Parte 1 confere o texto; parte 2 roda a SQL num banco DESCARTÁVEL criado do instantâneo da
// cópia local (contêiner ntb-vendas-local-db, 127.0.0.1) e apagado no fim. Sem a cópia local, a parte 2 é pulada.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

const raiz = process.cwd();
const mig = readFileSync(join(raiz, 'supabase/migrations/214_motivo_da_cortesia.sql'), 'utf8');
const semComentarios = (s: string) => s.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');

test('214 continua só aditiva: mesma assinatura, nenhuma função nova, chaves novas só no retorno', () => {
  const sql = semComentarios(mig);
  assert.match(sql, /create or replace function public\.fetch_cash_shift_summary_secure\(p_shift_id uuid\)/i);
  assert.equal([...sql.matchAll(/create or replace function/gi)].length, 1);
  assert.doesNotMatch(sql, /drop |alter table|create table|grant |revoke /i);
  for (const chave of ['manager_discount_total', 'manager_discount_count', 'discount_by_reason', 'discount_breakdown', 'discount_by_partner', 'courtesy_by_authorizer', 'desconto_gerente', 'authorized_by']) {
    assert.ok(sql.includes(`'${chave}'`), `retorno traz ${chave}`);
  }
});

const CONTEINER = 'ntb-vendas-local-db';
const BASE = 'ntb_vendas_contrato_base';
const BANCO = 'ntb_t214_04_teste';
function psql(db: string, sql: string): string {
  return execFileSync('docker', ['exec', '-i', CONTEINER, 'psql', '-h', '127.0.0.1', '-U', 'supabase_admin', '-d', db, '-v', 'ON_ERROR_STOP=1', '-tA'], { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
}
function temBanco(): boolean {
  try { return psql('postgres', `select 1 from pg_database where datname='${BASE}'`) === '1'; } catch { return false; }
}

test('resumo do turno no banco local descartável', { skip: !temBanco() && 'cópia local do banco (Docker) não está no ar; SQL não executada' }, () => {
  psql('postgres', `drop database if exists ${BANCO}`);
  psql('postgres', `create database ${BANCO} template ${BASE}`);
  try {
    const q = (sql: string) => psql(BANCO, sql);
    const resumo = (turno: string) => JSON.parse(q(`select public.fetch_cash_shift_summary_secure('${turno}'::uuid)`)) as Record<string, any>;
    const loja = q(`select id from stores where coalesce(is_active,true) order by created_at limit 1`).split('\n')[0];
    q(`update stores set config = coalesce(config,'{}'::jsonb) || '{"charge_service_fee": true, "service_fee_rate": 0.1}'::jsonb where id='${loja}'`);
    const turno = q(`insert into cash_shifts (store_id, opening_float, status) values ('${loja}', 100, 'open') returning id`).split('\n')[0];
    let numMesa = 9000;
    let n = 0;
    const conta = (opts: { balcao?: boolean; itens: number[]; metodos: object[]; desconto?: object; total: number }) => {
      n += 1;
      const mesa = opts.balcao ? null : q(`insert into tables (store_id, number) values ('${loja}', ${numMesa++}) returning id`).split('\n')[0];
      const pd = { payment_id: `pg-${n}`, cash_shift_id: turno, total: opts.total, methods: opts.metodos, pago_em: new Date().toISOString(), operador_nome: 'Caixa Teste', ...(opts.desconto ? { discount: opts.desconto } : {}) };
      const pedido = q(`insert into orders (store_id, ${mesa ? 'table_id, ' : ''}status, order_type, payment_details) values ('${loja}', ${mesa ? `'${mesa}', ` : ''}'delivered', '${opts.balcao ? 'counter' : 'table'}', $j$${JSON.stringify(pd)}$j$::jsonb) returning id`).split('\n')[0];
      for (const preco of opts.itens) q(`insert into order_items (order_id, store_id, quantity, price_at_time, status) values ('${pedido}', '${loja}', 1, ${preco}, 'delivered')`);
    };
    const desc = (motivo: string, total_desconto: number, total_bruto: number, extra: object = {}) => ({ tipo: 'VALUE', valor: total_desconto, total_desconto, total_bruto, motivo, autorizacao_id: null, autorizado_por: 'Gerente Teste', ...extra });

    // Contas SEM nada novo (app antigo): o resumo antes da 214 e depois dela só difere nas chaves novas.
    conta({ itens: [60], metodos: [{ method: 'VOUCHER', amount: 20 }, { method: 'PIX', amount: 40 }], total: 60 });
    conta({ itens: [30], metodos: [{ method: 'PIX', amount: 33 }], total: 33 }); // 30 + 3 de taxa
    conta({ itens: [40], metodos: [{ method: 'COURTESY', amount: 40 }], total: 40 }); // cortesia sem quem liberou
    const antes = resumo(turno);
    q(mig);
    const depois = resumo(turno);
    const novas = ['courtesy_by_reason', 'courtesy_by_partner', 'courtesy_by_authorizer', 'manager_discount_total', 'manager_discount_count', 'discount_by_reason', 'discount_breakdown', 'discount_by_partner'];
    const limpa = (r: Record<string, any>) => {
      const c = JSON.parse(JSON.stringify(r));
      for (const k of novas) delete c[k];
      for (const a of c.accounts ?? []) { delete a.desconto_gerente; for (const f of a.formas ?? []) { delete f.courtesy_reason; delete f.partner_name; delete f.authorized_by; } }
      return c;
    };
    assert.deepEqual(limpa(depois), limpa(antes), 'sem desconto do gerente, tudo o que o app antigo lê sai igual a antes');
    assert.equal(depois.manager_discount_total, 0);
    assert.deepEqual(depois.discount_by_reason, {});
    assert.deepEqual(depois.discount_breakdown, []);
    assert.equal(depois.service_fee_total, 3);

    // Agora as contas com o desconto do gerente
    // 1) mesa: itens 100 + taxa 10 = 110; desconto 11 (10%) de sócio -> cobra 99
    conta({ itens: [100], metodos: [{ method: 'PIX', amount: 99 }], total: 99, desconto: desc('SOCIO', 11, 110, { tipo: 'PERCENT', valor: 10, partner_name: 'Maria' }) });
    // 2) balcão: 50 sem taxa, R$ 5 de cliente -> cobra 45
    conta({ balcao: true, itens: [50], metodos: [{ method: 'CASH', amount: 45 }], total: 45, desconto: desc('CLIENTE', 5, 50) });
    // 3) 99%: 100 -> cobra 0,01 em dinheiro (a venda segue: conta paga, itens e fechamento)
    conta({ balcao: true, itens: [100], metodos: [{ method: 'CASH', amount: 0.01 }], total: 0.01, desconto: desc('OUTRO', 99.99, 100, { motivo_texto: 'aniversario', autorizado_por: 'gerente   teste' }) });
    // 4) cortesia liberada pelo gerente, outra de sócio e outra liberada por quem escreveu com maiúscula diferente
    conta({ itens: [25], metodos: [{ method: 'COURTESY', amount: 25, courtesy_reason: 'CORTESIA', authorized_by: 'Gerente Teste', authorization_id: null }], total: 25 });
    conta({ itens: [15], metodos: [{ method: 'COURTESY', amount: 15, courtesy_reason: 'SOCIOS', partner_name: 'João', authorized_by: 'GERENTE TESTE', authorization_id: null }], total: 15 });
    // 5) desconto numa conta ESTORNADA não conta
    n += 1;
    const mesaE = q(`insert into tables (store_id, number) values ('${loja}', ${numMesa++}) returning id`).split('\n')[0];
    const pdE = { payment_id: 'pg-estorno', cash_shift_id: turno, total: 18, methods: [{ method: 'PIX', amount: 18 }], discount: desc('CLIENTE', 2, 20), pago_em: new Date().toISOString() };
    const pedE = q(`insert into orders (store_id, table_id, status, order_type, payment_details) values ('${loja}', '${mesaE}', 'canceled', 'table', $j$${JSON.stringify(pdE)}$j$::jsonb) returning id`).split('\n')[0];
    q(`insert into order_items (order_id, store_id, quantity, price_at_time, status) values ('${pedE}', '${loja}', 1, 20, 'delivered')`);

    const r = resumo(turno);
    // faturamento já líquido: 40+20 voucher/pix + 33 + 99 + 45 + 0,01
    assert.equal(r.payments_total, 237.01);
    assert.equal(r.totals_by_method.PIX, 172);
    assert.equal(r.totals_by_method.VOUCHER, 20);
    assert.equal(r.totals_by_method.CASH, 45.01);
    assert.equal(r.manager_discount_total, 115.99);
    assert.equal(r.manager_discount_count, 3);
    assert.deepEqual(r.discount_by_reason, { SOCIO: { total: 11, contas: 1 }, CLIENTE: { total: 5, contas: 1 }, OUTRO: { total: 99.99, contas: 1 } });
    // por motivo E quem liberou (o mesmo nome com maiúscula/espaço diferente soma junto)
    assert.deepEqual(r.discount_breakdown.map((x: any) => [x.motivo, x.total, x.contas]), [['OUTRO', 99.99, 1], ['SOCIO', 11, 1], ['CLIENTE', 5, 1]]);
    assert.ok(r.discount_breakdown.every((x: any) => /gerente\s+teste/i.test(x.autorizado_por)));
    assert.deepEqual(r.discount_by_partner, { Maria: { total: 11, contas: 1 } });
    // cortesia: quem liberou (o mesmo nome com grafia diferente soma junto; a de antes sem registro fica à parte)
    assert.equal(r.courtesy_total, 80);
    assert.deepEqual(Object.fromEntries(Object.entries(r.courtesy_by_authorizer).map(([k, v]: [string, any]) => [k.toLowerCase(), [v.total, v.contas]])), { 'gerente teste': [40, 2], 'sem registro': [40, 1] });
    assert.deepEqual(r.courtesy_by_partner, { 'João': { total: 15, contas: 1 } });
    // a conta fecha: itens - cupom - desconto do gerente + taxa + outras + pago a mais - cortesia em conta paga = faturado
    assert.equal(r.items_total, 60 + 30 + 100 + 50 + 100);
    assert.equal(r.discount_total, 0);
    assert.equal(r.service_fee_total, 13); // 3 de antes + 10 da conta com desconto (a taxa não some)
    assert.equal(Math.round((r.items_total - r.discount_total - r.manager_discount_total + r.service_fee_total + r.other_fees_total + r.overpaid_total - r.courtesy_partial_total) * 100) / 100, r.payments_total);
    // 99%: a conta existe, foi paga e entra na contagem e nos produtos (a baixa de estoque acontece no pedido, igual a toda venda)
    assert.equal(r.payments_count, 5); // 4 normais + a de R$ 0,01; cortesias e a estornada não contam
    const conta99 = r.accounts.find((a: any) => a.recebido === 0.01);
    assert.ok(conta99 && conta99.desconto_gerente === 99.99);
    // contas: desconto do gerente em cada uma e quem liberou a cortesia em cada forma
    assert.equal(r.accounts.find((a: any) => a.itens === 100 && a.recebido === 99).desconto_gerente, 11);
    const formaCortesia = r.accounts.flatMap((a: any) => a.formas).filter((f: any) => f.method === 'COURTESY');
    assert.deepEqual(formaCortesia.map((f: any) => f.authorized_by ?? null).sort(), ['GERENTE TESTE', 'Gerente Teste', null]);

    // Aplicar de novo (idempotente) e rodar a volta: a função volta a ser a de produção
    q(mig);
    assert.deepEqual(resumo(turno), r);
    q(readFileSync(join(raiz, 'supabase/rollbacks/214_voltar.sql'), 'utf8'));
    const volta = resumo(turno);
    for (const k of novas) assert.equal(k in volta, false, `${k} some na volta`);
  } finally {
    psql('postgres', `drop database if exists ${BANCO}`);
  }
});
