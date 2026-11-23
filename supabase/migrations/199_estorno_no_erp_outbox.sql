-- 199: estorno no ERP quando item ou pedido já baixado é cancelado (F-07 e F-10, ticket 33).
-- Antes: cancelar item (cancel_order_item_v2 / cancelar_itens_v3) ou pedido não avisava o ERP; a saída da venda ficava no ledger.
-- Agora: um gatilho no banco (pega TODOS os caminhos de cancelamento) grava uma linha na fila `integracao_estornos`, e o job do
-- servidor (lib/estornoEstoqueServidor.ts, ciclo da baixa) chama /api/integracao/venda/estornar. Só entra na fila pedido que JÁ tem
-- baixa registrada (integracao_baixas). O ERP confere o que já saiu: repetir o estorno não devolve em dobro.
-- 100% ADITIVA: tabela e funções novas; nenhuma função existente muda (cancel_order_item_v2 continua igual e responde igual).
-- Tabela fechada: RLS ligada, sem policy, sem grant para anon/authenticated (só o servidor, service_role).
begin;

create table if not exists public.integracao_estornos (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  order_id uuid not null references public.orders(id) on delete cascade,
  item_id uuid references public.order_items(id) on delete cascade,      -- null = pedido inteiro cancelado
  tipo text not null check (tipo in ('item', 'pedido')),
  status text not null default 'pending' check (status in ('pending', 'ok', 'erro', 'manual')),
  tentativas integer not null default 0,
  ultimo_erro text,
  resultado jsonb,
  proxima_tentativa timestamptz not null default now(),
  em_processamento_ate timestamptz,
  resolvido_em timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- idempotência: um item cancelado gera UMA linha; um pedido cancelado gera UMA linha.
create unique index if not exists integracao_estornos_um_por_item on public.integracao_estornos (item_id) where item_id is not null;
create unique index if not exists integracao_estornos_um_por_pedido on public.integracao_estornos (order_id) where tipo = 'pedido';
create index if not exists idx_integracao_estornos_fila on public.integracao_estornos (status, proxima_tentativa);
alter table public.integracao_estornos enable row level security;
revoke all on public.integracao_estornos from anon, authenticated;
grant all on public.integracao_estornos to service_role;

-- Gatilho do item: item que vira cancelado (UPDATE) ou nasce cancelado (parte cancelada de um item, migration 183).
create or replace function public._estorno_fila_item() returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  if new.status = 'canceled' and (tg_op = 'INSERT' or old.status is distinct from 'canceled')
     and exists (select 1 from integracao_baixas b where b.order_id = new.order_id) then
    insert into integracao_estornos (store_id, order_id, item_id, tipo) values (new.store_id, new.order_id, new.id, 'item') on conflict do nothing;
  end if;
  return new;
exception when others then
  -- nunca derruba o cancelamento do garçom/caixa: a varredura do job reenfileira o que faltar.
  raise warning 'estorno_fila_item: %', sqlerrm;
  return new;
end $$;
revoke all on function public._estorno_fila_item() from public, anon, authenticated;

create or replace function public._estorno_fila_pedido() returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  if new.status = 'canceled' and old.status is distinct from 'canceled'
     and exists (select 1 from integracao_baixas b where b.order_id = new.id) then
    insert into integracao_estornos (store_id, order_id, item_id, tipo) values (new.store_id, new.id, null, 'pedido') on conflict do nothing;
  end if;
  return new;
exception when others then
  raise warning 'estorno_fila_pedido: %', sqlerrm;
  return new;
end $$;
revoke all on function public._estorno_fila_pedido() from public, anon, authenticated;

drop trigger if exists trg_estorno_fila_item on public.order_items;
create trigger trg_estorno_fila_item after insert or update of status on public.order_items
  for each row execute function public._estorno_fila_item();
drop trigger if exists trg_estorno_fila_pedido on public.orders;
create trigger trg_estorno_fila_pedido after update of status on public.orders
  for each row execute function public._estorno_fila_pedido();

notify pgrst, 'reload schema';
commit;

-- =====================================================================================================================
-- PLANO DE VOLTA ATRÁS: rodar supabase/rollbacks/199_voltar.sql (tira os 2 gatilhos e as 2 funções e apaga a fila).
-- Estornos que o ERP já recebeu ficam no ledger do ERP (são devoluções corretas). Linhas ainda 'pending' se perdem: antes de voltar,
-- conferir `select * from integracao_estornos where status <> 'ok'`.
