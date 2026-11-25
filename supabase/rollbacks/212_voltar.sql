-- Volta atrás da 212: devolve update_store_maquininhas_secure ao corpo da 195 (qualquer sessão da equipe da loja, inclusive caixa e cozinha, muda as maquininhas).
-- Não altera nenhum dado (stores.maquininhas fica como está).
begin;

create or replace function public.update_store_maquininhas_secure(p_store_id uuid, p_maquininhas text[], p_token text default null)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare v_lista text[];
begin
  if not _sessao_equipe_ok(p_token, p_store_id, false) then return jsonb_build_object('success', false, 'message', 'Sessão vencida. Saia e entre de novo.'); end if;
  v_lista := coalesce(p_maquininhas, '{}');
  if exists (select 1 from unnest(v_lista) m where m is null or m <> all (array['getnet','rede','cielo','stone','pagseguro','mercadopago','sumup'])) then
    return jsonb_build_object('success', false, 'message', 'Maquininha desconhecida.');
  end if;
  update stores set maquininhas = (select coalesce(array_agg(distinct m order by m), '{}') from unnest(v_lista) m) where id = p_store_id;
  if not found then return jsonb_build_object('success', false, 'message', 'Loja não encontrada.'); end if;
  return jsonb_build_object('success', true);
end $$;
grant execute on function public.update_store_maquininhas_secure(uuid, text[], text) to anon, authenticated;

notify pgrst, 'reload schema';
commit;
