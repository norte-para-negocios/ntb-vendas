-- Volta da migration 200 (estorno no ERP por fila). Conferir antes: select * from integracao_estornos where status <> 'ok';
begin;
drop trigger if exists trg_estorno_fila_item on public.order_items;
drop trigger if exists trg_estorno_fila_pedido on public.orders;
drop function if exists public._estorno_fila_item();
drop function if exists public._estorno_fila_pedido();
drop table if exists public.integracao_estornos;
notify pgrst, 'reload schema';
commit;
