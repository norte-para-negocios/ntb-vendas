-- Volta atrás da 204: devolve taxa (add_fee_item_secure por uuid), esgotar (v2 por uuid), verificar supervisor e fechar caixa (por uuid) à chave anônima
-- e apaga as funções novas (close_cash_shift_v2, verify_cash_supervisor_v2) e a tabela de aprovações. Reabre o furo C3 da revisão do Vendas.
-- Rodar só se a 204 precisar sair. Só apaga as aprovações de supervisor pendentes (valem 24 horas); nenhum outro dado.
begin;

-- taxa: a base volta a ser a função de 8 argumentos (corpo intacto, é a mesma função renomeada)
drop function if exists public.add_fee_item_secure(uuid, uuid, uuid, integer, uuid, text, numeric, numeric, text);
alter function public._add_fee_item_secure_base(uuid, uuid, uuid, integer, uuid, text, numeric, numeric) rename to add_fee_item_secure;
grant execute on function public.add_fee_item_secure(uuid, uuid, uuid, integer, uuid, text, numeric, numeric) to public, anon, authenticated;

-- esgotar, supervisor e fechar caixa por uuid voltam às grants de antes
grant execute on function public.set_product_sold_out_v2(uuid, uuid, boolean, uuid) to public, anon, authenticated;
grant execute on function public.verify_cash_supervisor_secure(uuid, text, text) to public, anon, authenticated;
grant execute on function public.close_cash_shift_secure(uuid, numeric, jsonb, numeric, uuid, text) to anon, authenticated;

drop function if exists public.close_cash_shift_v2(uuid, numeric, jsonb, numeric, text, text);
drop function if exists public.verify_cash_supervisor_v2(uuid, text, text, text);
drop table if exists public.aprovacoes_caixa;

notify pgrst, 'reload schema';
commit;
