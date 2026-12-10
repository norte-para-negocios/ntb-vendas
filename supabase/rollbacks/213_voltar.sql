-- Volta atrás da 213 (chave por loja): devolve cada função ao corpo que estava na produção e apaga a chave e o histórico.
-- Com a chave desligada em todas as lojas (o normal), voltar não muda nada para os apps. Com a chave LIGADA em alguma loja, voltar a desliga na marra
-- (as regras da trava deixam de existir). Não apaga pedido, venda nem pagamento. Perde: travas_loja e travas_loja_historico.
-- close_cash_shift_v2 continua como estava (a 213 não mexeu nele).
begin;

drop function if exists public.create_order_v3(uuid, uuid, text, text, jsonb, text, text, uuid, text, text);
alter function public._create_order_v3_base(uuid, uuid, text, text, jsonb, text, text, uuid) rename to create_order_v3;
grant execute on function public.create_order_v3(uuid, uuid, text, text, jsonb, text, text, uuid) to public, anon, authenticated; -- estas 4 tinham EXECUTE para PUBLIC antes da 213

drop function if exists public.create_order_secure(uuid, uuid, text, text, jsonb, text, text, text, text);
alter function public._create_order_secure_base(uuid, uuid, text, text, jsonb, text, text) rename to create_order_secure;
grant execute on function public.create_order_secure(uuid, uuid, text, text, jsonb, text, text) to anon, authenticated;

drop function if exists public.close_table_orders_secure(uuid, text, jsonb);
alter function public._close_table_orders_secure_base(uuid, text, jsonb) rename to close_table_orders_secure;
grant execute on function public.close_table_orders_secure(uuid, text, jsonb) to anon, authenticated;

drop function if exists public.close_table_orders_v2(uuid, text, jsonb, uuid, text);
alter function public._close_table_orders_v2_base(uuid, text, jsonb, uuid, text) rename to close_table_orders_v2;
grant execute on function public.close_table_orders_v2(uuid, text, jsonb, uuid, text) to anon, authenticated;

drop function if exists public.close_cash_shift_secure(uuid, numeric, jsonb, numeric, uuid, text);
alter function public._close_cash_shift_secure_213(uuid, numeric, jsonb, numeric, uuid) rename to close_cash_shift_secure;
grant execute on function public.close_cash_shift_secure(uuid, numeric, jsonb, numeric, uuid) to anon, authenticated;

drop function if exists public.open_cash_shift_secure(uuid, uuid, numeric, text, text);
alter function public._open_cash_shift_secure_base(uuid, uuid, numeric, text) rename to open_cash_shift_secure;
grant execute on function public.open_cash_shift_secure(uuid, uuid, numeric, text) to anon, authenticated;

drop function if exists public.move_table_v2(uuid, uuid, uuid, text);
alter function public._move_table_v2_base(uuid, uuid, uuid) rename to move_table_v2;
grant execute on function public.move_table_v2(uuid, uuid, uuid) to public, anon, authenticated; -- estas 4 tinham EXECUTE para PUBLIC antes da 213

drop function if exists public.cancel_order_item_v2(uuid, uuid, text, text, text, text);
alter function public._cancel_order_item_v2_base(uuid, uuid, text, text, text) rename to cancel_order_item_v2;
grant execute on function public.cancel_order_item_v2(uuid, uuid, text, text, text) to public, anon, authenticated; -- estas 4 tinham EXECUTE para PUBLIC antes da 213

drop function if exists public.toggle_service_fee_secure(uuid, boolean, text);
alter function public._toggle_service_fee_secure_base(uuid, boolean) rename to toggle_service_fee_secure;
grant execute on function public.toggle_service_fee_secure(uuid, boolean) to public, anon, authenticated; -- estas 4 tinham EXECUTE para PUBLIC antes da 213

drop function if exists public.definir_trava_loja(uuid, text, boolean, text);
drop function if exists public._trava_ligada(uuid, text);
drop trigger if exists trg_travas_loja_registrar on public.travas_loja;
drop function if exists public._travas_loja_registrar();
drop table if exists public.travas_loja_historico;
drop table if exists public.travas_loja;
drop function if exists public._travas_loja_historico_imutavel(); -- só depois da tabela (os gatilhos de histórico imutável dependem dela)
-- provas_lancador e verify_store_staff_password_secure ficam como estavam (a 213 não mexeu).

notify pgrst, 'reload schema';
commit;
