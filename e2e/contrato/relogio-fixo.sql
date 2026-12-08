-- RELÓGIO FIXO do contrato (só na cópia local; aplicado pelo e2e/contrato/banco.sh restaurar, no gravador E no portão).
-- Por quê: o preço por horário (price_schedules, migration 153) depende da hora. O app calcula o total com o relógio dele e o servidor
-- recalcula com now() (effective_product_price). Um contrato gravado às 13h de segunda (Pudim no almoço = R$ 10) e repetido às 4h
-- (Pudim = R$ 14) reprova sozinho: close_table_orders_v2 responde "valor pago menor que o total" e perde `.fechados`. Foi o defeito
-- do Android 1.0.54 (#1059, R$ 29,00 contra R$ 27,50 gravado), visto em 08/12/2026.
-- O que faz: congela cada regra no estado que ela teria no instante de referência :'relogio' (padrão: segunda 07/12/2026 12:00, fuso
-- da própria regra, que é quando o contrato do Android foi gravado). Regra que valia nesse instante vira "o dia todo, todo dia" (days = todos os 7,
-- nunca null: o app recebe a mesma forma); regra que não valia vira janela vazia (das 00:00 às 00:00). Mesma conta de public.effective_product_price e de lib/priceSchedule.ts.
-- As linhas continuam existindo e ativas (o app lê price_schedules e recebe a mesma forma); só a hora deixa de importar.
update price_schedules s set
  days = case when x.vale then '{0,1,2,3,4,5,6}'::int[] else s.days end,
  time_from = '00:00',
  time_until = case when x.vale then '24:00'::time else '00:00'::time end
from (
  select r.id,
    case when r.time_from <= r.time_until then
      l.t >= r.time_from and l.t < r.time_until and (r.days is null or l.dow = any(r.days))
    else
      (l.t >= r.time_from and (r.days is null or l.dow = any(r.days)))
      or (l.t < r.time_until and (r.days is null or ((l.dow + 6) % 7) = any(r.days)))
    end as vale
  from price_schedules r
  cross join lateral (select (:'relogio')::timestamp as ts) ref
  cross join lateral (select ref.ts::time as t, extract(dow from ref.ts)::int as dow) l
) x
where x.id = s.id;
