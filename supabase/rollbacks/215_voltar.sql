-- Volta atrás da 215 (autorização do gerente): apaga as duas funções novas e a tabela de autorizações.
-- Nada existente muda: a 215 só criou estes três objetos. PERDE o registro de quem liberou desconto/cortesia (autorizacoes_gerente);
-- os pedidos já gravados com payment_details.discount.autorizacao_id continuam intactos, só o id deixa de apontar para uma linha.
-- Contas já fechadas com desconto continuam como estão (payment_details.discount é só dado); depois da volta o app novo recusa
-- fechar mesa com desconto até a 215 voltar a existir. Antes de rodar, se quiser guardar o registro: select * from autorizacoes_gerente;
begin;

drop function if exists public.close_table_orders_desconto_v1(uuid, text, jsonb, uuid, text);
drop function if exists public.autorizar_gerente_secure(uuid, text, text, text, numeric, text, text);
drop table if exists public.autorizacoes_gerente;

notify pgrst, 'reload schema';
commit;
