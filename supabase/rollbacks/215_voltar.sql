-- Volta atrás da 215 (autorização do gerente): apaga a função nova e a tabela de autorizações.
-- Nada existente muda: a 215 só criou estes dois objetos. PERDE o registro de quem liberou desconto/cortesia (autorizacoes_gerente);
-- os pedidos já gravados com payment_details.discount.autorizacao_id continuam intactos, só o id deixa de apontar para uma linha.
-- Antes de rodar, se quiser guardar o registro: select * from autorizacoes_gerente;
begin;

drop function if exists public.autorizar_gerente_secure(uuid, text, text, text, numeric, text, text);
drop table if exists public.autorizacoes_gerente;

notify pgrst, 'reload schema';
commit;
