-- 208 (revisão do Vendas, achado A9): a varredura que a 199 prometia ("o job reenfileira o que o gatilho deixou de gravar") não existia.
--
--  Os gatilhos da 199 (_estorno_fila_item e _estorno_fila_pedido) engolem qualquer erro para nunca derrubar o cancelamento do garçom/caixa.
--  Se um deles falhasse, o item ou pedido cancelado depois da baixa ficava SEM linha na fila de estorno e a saída ficava no ledger do ERP, em silêncio.
--
--  Agora: varrer_estornos_faltando_secure (só o servidor, service_role) enfileira o que faltou, e o ciclo do job de estorno
--  (lib/estornoEstoqueServidor.ts) chama a varredura antes de processar a fila.
--    - Item: cancelado DEPOIS de a baixa do pedido existir (a hora vem do evento `item_cancelado` da auditoria, que guarda o item_id) e sem linha na fila.
--      Item cancelado ANTES da baixa nunca entra: a baixa já saiu sem ele e o estorno devolveria uma unidade que não saiu.
--    - Pedido: cancelado (orders.updated_at) depois da baixa e sem linha de pedido na fila.
--    - Só olha os últimos 14 dias. Idempotente (índices únicos da 199 + on conflict do nothing). Devolve quantas linhas criou.
--
-- ORDEM DE DEPLOY (produção, quando o Joaquim mandar): migration primeiro; o job novo do app chama a função (sem ela, o job só registra o erro e segue).
-- NÃO aplicada na produção. Cópia local: scripts/local/local.sh, banco ntb_vendas em 127.0.0.1:54430.
-- Volta atrás: supabase/rollbacks/208_voltar.sql.
begin;

create or replace function public.varrer_estornos_faltando_secure(p_store_id uuid default null) returns integer
language plpgsql security definer set search_path to 'public' as $$
declare n_item int := 0; n_ped int := 0;
begin
  with novos as (
    insert into integracao_estornos (store_id, order_id, item_id, tipo)
    select distinct on (oi.id) oi.store_id, oi.order_id, oi.id, 'item'
      from cash_shift_audit_events ev
      join order_items oi on oi.id = (ev.details->>'item_id')::uuid
      join integracao_baixas b on b.order_id = oi.order_id
     where ev.event_type = 'item_cancelado'
       and ev.created_at > now() - interval '14 days'
       and ev.details->>'item_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       and ev.created_at > b.created_at
       and oi.status = 'canceled'
       and (p_store_id is null or oi.store_id = p_store_id)
       and not exists (select 1 from integracao_estornos e where e.item_id = oi.id)
    on conflict do nothing
    returning 1)
  select count(*) into n_item from novos;

  with novos as (
    insert into integracao_estornos (store_id, order_id, item_id, tipo)
    select o.store_id, o.id, null, 'pedido'
      from orders o join integracao_baixas b on b.order_id = o.id
     where o.status = 'canceled'
       and o.updated_at > b.created_at
       and o.updated_at > now() - interval '14 days'
       and (p_store_id is null or o.store_id = p_store_id)
       and not exists (select 1 from integracao_estornos e where e.order_id = o.id and e.tipo = 'pedido')
    on conflict do nothing
    returning 1)
  select count(*) into n_ped from novos;

  return n_item + n_ped;
end $$;
revoke all on function public.varrer_estornos_faltando_secure(uuid) from public, anon, authenticated;
grant execute on function public.varrer_estornos_faltando_secure(uuid) to service_role;

notify pgrst, 'reload schema';
commit;
