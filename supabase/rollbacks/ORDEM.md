# Ordem de volta atrás das migrations 196 a 212 (Norte Vendas)

Cada `NNN_voltar.sql` desfaz só a migration de mesmo número e deixa o banco no estado que ela encontrou. Os corpos das funções vêm do banco de
produção (backup de 21/11/2026) para 196, 197 e 198, e do corpo anterior da migration anterior para 199 em diante.

> A `195_maquininhas_da_loja.sql` (recurso da maquininha, vinda da `main`) não tem volta aqui: ela é independente das 196 a 211 (só soma a coluna `stores.maquininhas` e a função `update_store_maquininhas_secure`). A 212 só reescreve essa função (confere sessão de gestão); a volta da 212 devolve o corpo da 195. Estas migrations eram 195 a 210 antes de integrar com a `main` (renumeradas em 24/11/2026: antigo + 1).

> A `214_motivo_da_cortesia.sql` (motivo da cortesia, Consumo sócios por sócio e Voucher como forma própria, 11 e 15/12/2026) é independente das 196 a 213: só reescreve `fetch_cash_shift_summary_secure` a partir do corpo que estava na produção. `214_voltar.sql` devolve esse corpo e não depende de nenhuma outra volta. Se o pacote 196-213 for reaplicado depois, conferir se ele redefine essa função e refazer nela as adições da 214.

> A `215_autorizacao_do_gerente.sql` (autorização do gerente para desconto e cortesia, 15/12/2026) é independente das 196 a 214: só cria a tabela `autorizacoes_gerente` e as funções `autorizar_gerente_secure` e `close_table_orders_desconto_v1`, sem reescrever nada. `215_voltar.sql` apaga as três (perde o registro de quem liberou) e pode rodar a qualquer momento, antes ou depois das outras voltas.

**Regra: de trás para frente. Nunca pule um número e nunca volte a 196 com a 204 ainda aplicada.** Cada migration usa funções da anterior.
Todas rodam em `begin ... commit`, não apagam pedido, venda nem pagamento. Rodar com `psql -v ON_ERROR_STOP=1 -f <arquivo>`.

| Ordem | Arquivo | Desfaz | Depende de (precisa já ter voltado) | O que perde ao voltar |
|---|---|---|---|---|
| 0 | `213_voltar.sql` | chave por loja `exigir_app_novo` e a 198 refeita (invólucros lendo a chave) | nada | apaga `travas_loja` e `travas_loja_historico`; devolve cada função ao corpo de antes |
| 1 | `212_voltar.sql` | maquininhas da loja só com sessão de gestão (`update_store_maquininhas_secure`) | nada | caixa e cozinha com sessão voltam a poder mudar as maquininhas da loja (corpo da 195) |
| 2 | `211_voltar.sql` | rótulo do modo Aberto explícito (`p_modo_aberto`) | nada | o rótulo "Pedido pelo modo Aberto" volta a valer para qualquer nome vazio; o app novo sem a função de 6 argumentos repete a chamada sem o argumento |
| 3 | `210_voltar.sql` | pré-filtro de datas do histórico de vendas | 211 | volta a varrer a loja inteira a cada chamada (mais lento, mesmo resultado) |
| 4 | `209_voltar.sql` | função de varredura de estornos faltando | 210 | o job para de reenfileirar estorno que o gatilho engoliu (só registra o erro no log) |
| 5 | `208_voltar.sql` | recusas `pago` e `faturado` do cancelar item pelo KDS/senha antiga | 209 | volta a cancelar item de conta paga/faturada por essas duas funções; a função antiga volta à chave anônima |
| 6 | `207_voltar.sql` | cargo só da lista, `_ator_dono`, CHECK de cargo | 208 | volta a aceitar qualquer texto como cargo |
| 7 | `206_voltar.sql` | gerente não mexe no dono | 207 | gerente volta a poder trocar a senha do dono |
| 8 | `205_voltar.sql` | taxa/esgotar/fechar caixa por token, supervisor por senha | 206 | volta a confiar em uuid enviado; apaga a tabela `aprovacoes_caixa` (aprovações de supervisor, valem 24 h) |
| 9 | `204_voltar.sql` | histórico de vendas com sessão | 205 | volta a entregar PIN da mesa e custo à chave anônima |
| 10 | `203_voltar.sql` | rótulo "Pedido pelo modo Aberto" | 204 | ocorrências novas deixam de ter o rótulo (as já gravadas ficam) |
| 11 | `202_voltar.sql` | `sem_permissao` sem nome | 203 | a resposta volta a mostrar nome e cargo de quem digitou a senha |
| 12 | `201_voltar.sql` | pedido pago, esgotar pela matriz, nota autorizada | 202 | |
| 13 | `200_voltar.sql` | fila de estorno no ERP | 201 (e a 209, que usa a fila) | **apaga `integracao_estornos`**: conferir antes `select * from integracao_estornos where status <> 'ok'` |
| 14 | `199_voltar.sql` | pedido pending e data do pagamento | 200 | |
| 15 | `198_voltar.sql` | prova de quem chama (token e prova de senha) | 199 | apaga `provas_lancador` (provas de senha do modo Aberto, 30 dias); reabre F-15, F-17, F-18, F-21 |
| 16 | `197_voltar.sql` | `stores` só leitura, configuração e equipe com sessão | 198 | devolve a policy `allow_all_anon` em `stores` (F-20) |
| 17 | `196_voltar.sql` | funções antigas revogadas, leituras com sessão | 197 | reabre F-14, F-16, F-19 |

## Dependências entre as migrations

- 211 reescreve `cancelar_itens_v3` e `cancel_order_items_autorizado_secure` (corpos da 203/208). 210 reescreve a função da 204 (`fetch_sales_history_secure`); a 210 volta antes da 204. 204 usa `_sessao_estrita` (196) e `_sessao_da_loja` (nova). 205 usa `_sessao_ator`, `_ator_caixa`, `_ator_dono` (198). 206 usa `_sessao_dono`, `_sessao_gestao` (197).
- 209 usa a tabela `integracao_estornos` e o `integracao_baixas` (200 e 156). 207 reescreve funções da 197 e troca `_ator_dono` da 198. 208 reescreve funções da 198 e da 203.
- 201 e 203 reescrevem `cancelar_itens_v3` (193); 202, 203 e 208 reescrevem `cancel_order_items_autorizado_secure` (180).
- As funções de apoio (`_sessao_*`, `_ator_*`, `_usuario_da_sessao`) só são apagadas pela volta da migration que as criou, quando nenhuma migration posterior ainda está aplicada.

## Como foi conferido (cópia local, 24/11/2026)

Banco `ntb_rb` restaurado do esquema da cópia local com 196 a 211 aplicadas; rodadas as 16 voltas na ordem acima; o `md5` do corpo e as permissões de
TODAS as funções do esquema `public` ficaram iguais às do dump de produção de 21/11/2026 (a única diferença é espaço em branco em `fetch_sales_history_secure`).
Depois, as 16 migrations reaplicadas em ordem deram um esquema idêntico ao da cópia local.

A 212 (25/11/2026) foi conferida à parte: a volta devolve o corpo exato da 195 (comparado por `md5` de `pg_get_functiondef`) e a reaplicação da 212 deixa o esquema igual ao anterior.
