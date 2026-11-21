-- SEMENTE DE TESTE, SÓ DA CÓPIA LOCAL. Não é retrato da produção: roda no `restaurar`/`resetar` depois da limpeza de segredos,
-- nunca no dump e nunca na produção. Liga o KDS no Sertão e na ODARA e dá à loja ZZ (vazia no backup) mesas, locais de preparo,
-- cardápio, caixa e casos extremos para o robô de teste ter o que exercitar. Tudo que é semeado tem "[SEMENTE]" no nome/cliente.
-- Reaplicável: apaga o que ela mesma criou antes de criar de novo.

-- 1) KDS (cozinha e bar) ligado no Sertão e na ODARA, fluxo "kds" (no backup eles usam direct_print, sem KDS).
update public.stores
   set config = jsonb_set(jsonb_set(config, '{modules}', coalesce(config->'modules', '{}'::jsonb) || '{"kitchen_kds": true, "bar_kds": true}'::jsonb), '{order_flow}', '"kds"')
 where slug in ('sertao-vai-virar-mar', 'odara-beach');

do $semente$
declare
  zz uuid := (select id from public.stores where slug = 'zz-norte-erp-lab-nao-e-cliente');
  sertao uuid := (select id from public.stores where slug = 'sertao-vai-virar-mar');
  odara uuid := (select id from public.stores where slug = 'odara-beach');
  s_coz uuid; s_bar uuid; s_chapa uuid;
  c_prato uuid; c_beb uuid; c_sob uuid;
  p_prato uuid; p_pizza uuid; p_cerveja uuid; p_suco uuid; p_pudim uuid; p_esgot uuid; p_taxa uuid;
  g_tam uuid; g_add uuid;
  mesa uuid; ped uuid; cup uuid; turno uuid; op uuid;
  n int; lojas uuid[];
  l uuid;
begin
  -- Limpeza do que a semente criou antes (reaplicável).
  delete from public.orders where customer_name like '[SEMENTE]%';
  delete from public.price_schedules where name like '[SEMENTE]%';
  delete from public.discount_coupons where code like 'SEMENTE%';
  delete from public.products where name like '[SEMENTE]%';
  delete from public.categories where name like '[SEMENTE]%';
  delete from public.print_sectors where name like '[SEMENTE]%';
  delete from public.cash_shifts where notes like '[SEMENTE]%';

  -- 2) ZZ: módulos todos ligados (inclui Caixa e KDS), fluxo kds, taxa de serviço de 10%.
  update public.stores set config = config || jsonb_build_object(
      'modules', '{"menu": true, "admin": true, "caixa": true, "tables": true, "bar_kds": true, "counter": true, "kitchen_kds": true}'::jsonb,
      'order_flow', 'kds', 'charge_service_fee', true, 'service_fee_rate', 10, 'use_pin', false, 'allow_client_open', true)
   where id = zz;

  -- 3) ZZ: 20 mesas em duas áreas (a loja não tem nenhuma no backup).
  insert into public.tables (store_id, number, area)
  select zz, g, case when g <= 12 then 'Salão' else 'Varanda' end
    from generate_series(1, 20) g
   where not exists (select 1 from public.tables t where t.store_id = zz and t.number = g);

  -- 4) Locais de preparo, categorias e produtos de teste na ZZ (e um local nos outros dois, para o KDS ter por onde sair).
  insert into public.print_sectors (store_id, name, base) values (zz, '[SEMENTE] Cozinha', 'kitchen') returning id into s_coz;
  insert into public.print_sectors (store_id, name, base) values (zz, '[SEMENTE] Bar', 'bar') returning id into s_bar;
  insert into public.print_sectors (store_id, name, base) values (zz, '[SEMENTE] Chapa', 'kitchen') returning id into s_chapa;
  insert into public.categories (store_id, name, "order", sector_id) values (zz, '[SEMENTE] Pratos', 900, s_coz) returning id into c_prato;
  insert into public.categories (store_id, name, "order", sector_id) values (zz, '[SEMENTE] Bebidas', 901, s_bar) returning id into c_beb;
  insert into public.categories (store_id, name, "order") values (zz, '[SEMENTE] Sobremesas', 902) returning id into c_sob;

  insert into public.products (store_id, category_id, name, description, price, destination, prep_time_minutes, "order") values (zz, c_prato, '[SEMENTE] Prato do dia', 'Caso simples', 42.00, 'kitchen', 20, 1) returning id into p_prato;
  insert into public.products (store_id, category_id, name, description, price, destination, prep_time_minutes, "order", sector_id, ignore_category_sector) values (zz, c_prato, '[SEMENTE] Pizza (tamanho e adicionais)', 'Opcional obrigatório + opcional múltiplo', 50.00, 'kitchen', 25, 2, s_chapa, true) returning id into p_pizza;
  insert into public.products (store_id, category_id, name, description, price, destination, prep_time_minutes, "order") values (zz, c_beb, '[SEMENTE] Cerveja long neck', 'Vai para o bar; tem preço por horário', 12.00, 'bar', 3, 1) returning id into p_cerveja;
  insert into public.products (store_id, category_id, name, price, promo_price, destination, prep_time_minutes, "order", featured, tags) values (zz, c_beb, '[SEMENTE] Suco (promoção)', 10.00, 7.50, 'bar', 5, 2, true, '{vegano}') returning id into p_suco;
  insert into public.products (store_id, category_id, name, price, destination, prep_time_minutes, "order") values (zz, c_sob, '[SEMENTE] Pudim', 14.00, 'kitchen', 5, 1) returning id into p_pudim;
  insert into public.products (store_id, category_id, name, price, destination, "order", sold_out) values (zz, c_sob, '[SEMENTE] Esgotado', 20.00, 'kitchen', 2, true) returning id into p_esgot;
  insert into public.products (store_id, category_id, name, price, destination, "order", available) values (zz, c_sob, '[SEMENTE] Indisponível', 9.00, 'kitchen', 3, false);
  insert into public.products (store_id, category_id, name, price, destination, "order", fee_type, fee_percent, ncm) values (zz, c_prato, '[SEMENTE] Taxa de serviço (produto)', 0, 'kitchen', 99, 'percent', 10, '00000000') returning id into p_taxa;

  -- Opcionais: tamanho (obrigatório, escolha única) e adicionais (múltiplos, até 2).
  insert into public.product_option_groups (product_id, name, type, required, "order") values (p_pizza, 'Tamanho', 'single', true, 1) returning id into g_tam;
  insert into public.product_options (group_id, name, price_delta, "order") values (g_tam, 'Pequena', 0, 1), (g_tam, 'Média', 10, 2), (g_tam, 'Grande', 20, 3);
  insert into public.product_option_groups (product_id, name, type, required, min_select, max_select, "order") values (p_pizza, 'Adicionais', 'multiple', false, 0, 2, 2) returning id into g_add;
  insert into public.product_options (group_id, name, price_delta, "order") values (g_add, 'Queijo extra', 5, 1), (g_add, 'Bacon', 7, 2), (g_add, 'Borda', 6, 3);

  -- Preço por horário: happy hour -20% na cerveja, todos os dias das 17h às 19h; e categoria de sobremesas a R$ 10 no almoço.
  insert into public.price_schedules (store_id, name, product_id, discount_percent, days, time_from, time_until) values (zz, '[SEMENTE] Happy hour cerveja', p_cerveja, 20, '{0,1,2,3,4,5,6}', '17:00', '19:00');
  insert into public.price_schedules (store_id, name, product_id, price, days, time_from, time_until) values (zz, '[SEMENTE] Pudim no almoço', p_pudim, 10.00, '{1,2,3,4,5}', '11:00', '15:00');

  -- Cupom de desconto.
  insert into public.discount_coupons (store_id, code, type, value) values (zz, 'SEMENTE10', 'percent', 10) returning id into cup;

  -- 5) Caixa: um turno antigo fechado do dono de teste da ZZ (o turno de hoje o robô abre pela tela).
  select id into op from public.store_users where email = 'dono.zz@ntb-teste.local';
  insert into public.cash_shifts (store_id, operator_user_id, opened_at, closed_at, opening_float, closing_counted_cash, status, notes)
  values (zz, op, now() - interval '1 day 8 hours', now() - interval '1 day', 100, 100, 'closed', '[SEMENTE] turno de ontem') returning id into turno;

  -- 6) Pedidos de cenário na ZZ.
  -- Mesa 1: pedido em preparo e item pronto (aparece no KDS da cozinha e do bar).
  select id into mesa from public.tables where store_id = zz and number = 1;
  update public.tables set status = 'occupied', guest_count = 2, current_host_name = 'SEMENTE' where id = mesa;
  insert into public.orders (store_id, table_id, status, total, customer_name) values (zz, mesa, 'preparing', 68, '[SEMENTE] mesa 1 em preparo') returning id into ped;
  insert into public.order_items (order_id, store_id, product_id, quantity, status, price_at_time, added_by_role) values
    (ped, zz, p_prato, 1, 'preparing', 42, 'garcom'), (ped, zz, p_cerveja, 2, 'ready', 12, 'garcom'), (ped, zz, p_suco, 1, 'pending', 7.5, 'cliente');
  -- Mesa 2: item cancelado no meio da conta.
  select id into mesa from public.tables where store_id = zz and number = 2;
  update public.tables set status = 'occupied', guest_count = 3, current_host_name = 'SEMENTE' where id = mesa;
  insert into public.orders (store_id, table_id, status, total, customer_name) values (zz, mesa, 'accepted', 56, '[SEMENTE] mesa 2 item cancelado') returning id into ped;
  insert into public.order_items (order_id, store_id, product_id, quantity, status, price_at_time, notes, added_by_role) values
    (ped, zz, p_prato, 1, 'accepted', 42, '', 'garcom'), (ped, zz, p_pudim, 1, 'accepted', 14, 'sem calda', 'garcom'), (ped, zz, p_cerveja, 3, 'canceled', 12, 'cliente desistiu', 'garcom');
  -- Mesa 3: desconto por cupom no pedido.
  select id into mesa from public.tables where store_id = zz and number = 3;
  update public.tables set status = 'waiting_bill', guest_count = 2, current_host_name = 'SEMENTE' where id = mesa;
  insert into public.orders (store_id, table_id, status, total, customer_name, coupon_id, coupon_discount) values (zz, mesa, 'delivered', 84, '[SEMENTE] mesa 3 com cupom 10%', cup, 8.40) returning id into ped;
  insert into public.order_items (order_id, store_id, product_id, quantity, status, price_at_time, added_by_role) values (ped, zz, p_prato, 2, 'delivered', 42, 'garcom');
  -- Mesa 4: taxa de serviço retirada na conta.
  select id into mesa from public.tables where store_id = zz and number = 4;
  update public.tables set status = 'waiting_bill', guest_count = 4, service_fee_removed = true, current_host_name = 'SEMENTE' where id = mesa;
  insert into public.orders (store_id, table_id, status, total, customer_name) values (zz, mesa, 'delivered', 24, '[SEMENTE] mesa 4 sem taxa de serviço') returning id into ped;
  insert into public.order_items (order_id, store_id, product_id, quantity, status, price_at_time, added_by_role) values (ped, zz, p_cerveja, 2, 'delivered', 12, 'garcom');
  -- Mesa 5: pizza com opcionais (tamanho Grande + Bacon).
  select id into mesa from public.tables where store_id = zz and number = 5;
  update public.tables set status = 'occupied', guest_count = 2, current_host_name = 'SEMENTE' where id = mesa;
  insert into public.orders (store_id, table_id, status, total, customer_name) values (zz, mesa, 'accepted', 77, '[SEMENTE] mesa 5 pizza com opcionais') returning id into ped;
  insert into public.order_items (order_id, store_id, product_id, quantity, status, price_at_time, selected_options, notes, added_by_role)
  values (ped, zz, p_pizza, 1, 'accepted', 77, '[{"group_name":"Tamanho","option_name":"Grande","price_delta":20},{"group_name":"Adicionais","option_name":"Bacon","price_delta":7}]'::jsonb, 'meio a meio, sem cebola', 'garcom');
  -- Balcão: venda já paga no turno de ontem (dinheiro) e uma de balcão pendente.
  insert into public.orders (store_id, table_id, order_type, status, total, customer_name, payment_method, payment_details, created_at)
  values (zz, null, 'counter', 'delivered', 26, '[SEMENTE] balcão pago', 'cash', jsonb_build_object('method', 'cash', 'cash_shift_id', turno), now() - interval '1 day 4 hours') returning id into ped;
  insert into public.order_items (order_id, store_id, product_id, quantity, status, price_at_time, added_by_role, created_at) values (ped, zz, p_cerveja, 1, 'delivered', 12, 'garcom', now() - interval '1 day 4 hours'), (ped, zz, p_pudim, 1, 'delivered', 14, 'garcom', now() - interval '1 day 4 hours');
  insert into public.orders (store_id, table_id, order_type, status, total, customer_name) values (zz, null, 'counter', 'pending', 42, '[SEMENTE] balcão aguardando') returning id into ped;
  insert into public.order_items (order_id, store_id, product_id, quantity, status, price_at_time, added_by_role) values (ped, zz, p_prato, 1, 'pending', 42, 'garcom');

  -- 7) Sertão e ODARA: um pedido em preparo (um item de cozinha e um de bar) para o KDS ligado ter o que mostrar.
  foreach l in array array[sertao, odara] loop
    select id into mesa from public.tables where store_id = l and status = 'available' order by number desc limit 1;
    update public.tables set status = 'occupied', guest_count = 2, current_host_name = 'SEMENTE' where id = mesa;
    insert into public.orders (store_id, table_id, status, total, customer_name) values (l, mesa, 'preparing', 0, '[SEMENTE] KDS') returning id into ped;
    insert into public.order_items (order_id, store_id, product_id, quantity, status, price_at_time, added_by_role)
    select ped, l, x.id, 1, 'preparing', x.price, 'garcom' from (
      (select id, price from public.products where store_id = l and available and destination = 'kitchen' and price > 0 order by "order" limit 1)
      union all
      (select id, price from public.products where store_id = l and available and destination = 'bar' and price > 0 order by "order" limit 1)) x;
    update public.orders set total = (select coalesce(sum(price_at_time * quantity), 0) from public.order_items where order_id = ped) where id = ped;
  end loop;
end
$semente$;
