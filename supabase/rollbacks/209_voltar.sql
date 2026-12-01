-- Volta atrás da 209: apaga a função de varredura de estornos. Não altera a fila nem nenhum dado.
-- Depois disto o job do app (lib/estornoEstoqueServidor.ts) só registra o erro da varredura no log e segue processando a fila.
begin;
drop function if exists public.varrer_estornos_faltando_secure(uuid);
notify pgrst, 'reload schema';
commit;
