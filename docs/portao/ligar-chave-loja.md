# Ligar a chave `exigir_app_novo` numa loja (migration 213)

Só com OK do Joaquim, com a loja FECHADA, uma loja por vez. A chave é por loja; desligar volta tudo na hora, sem migration de volta.
O critério "ligar numa loja real" do ticket 10 fica PENDENTE até esse OK. Nunca ligue em loja real por conta própria.

## O que a chave faz
- Desligada (padrão de todas as lojas): o servidor responde como sempre, para qualquer versão de app, com ou sem token.
- Ligada: aquela loja passa a exigir a prova de quem chama (as regras da antiga 198): taxa, cancelar item, trocar mesa, abrir e fechar caixa, cortesia e pedido de garçom no nome de alguém da equipe. App antigo (sem token/prova) é recusado só nessa loja.

## Antes de ligar (todos os itens)
1. A migration 213 já está na produção (publicada por `scripts/publicar-migration.sh`, portão PASSOU).
2. App novo (que manda `p_token` e `p_prova`) publicado por `scripts/release-apps.sh` e instalado em TODOS os aparelhos da loja.
   - Windows: painel de versões (ticket 08) mostrando todos no app novo.
   - Android: não aparece em `app_instances`; confirmar aparelho por aparelho.
3. Cada computador do modo Aberto conferiu a senha uma vez COM internet no app novo (é daí que nasce a prova).
4. Fila offline vazia nos aparelhos (pedido feito sem internet com app antigo seria recusado depois).
5. Loja fechada e plano de volta à mão (abaixo).

## Ligar
Conectado ao servidor como `supabase_admin` (ou com a chave de serviço e um login Master):
```sql
select definir_trava_loja('<id da loja>'::uuid, 'exigir_app_novo', true);
-- via API (service_role + token Master): POST /rest/v1/rpc/definir_trava_loja {"p_loja":"...","p_trava":"exigir_app_novo","p_ligada":true,"p_token":"<token do Master>"}
```
Nunca pela chave anônima (a função não é acessível a ela).

## Conferir (com a loja ainda fechada)
- Lançar pedido de garçom, fechar conta, abrir e fechar caixa, tirar taxa, cancelar item e trocar mesa com o app novo.
- Quem estiver com app antigo vai ver "Sessão vencida" ou "Não foi possível confirmar quem está lançando": é o esperado; atualize o aparelho.

## Desligar (plano de volta, na hora)
```sql
select definir_trava_loja('<id da loja>'::uuid, 'exigir_app_novo', false);
```
Histórico de quem ligou e desligou: `select * from travas_loja_historico order by em desc;`
Estado atual: `select s.name, t.ligada from travas_loja t join stores s on s.id = t.store_id order by 1;`

## Voltar a migration inteira
`supabase/rollbacks/213_voltar.sql` (devolve as funções ao corpo de antes; apaga a chave e o histórico). Provado pelo checador do ticket 05.
