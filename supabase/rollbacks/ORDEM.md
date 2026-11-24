# Ordem de volta atrás das migrations 195 a 210 (Norte Vendas)

Cada `NNN_voltar.sql` desfaz só a migration de mesmo número e deixa o banco no estado que ela encontrou. Os corpos das funções vêm do banco de
produção (backup de 21/11/2026) para 195, 196 e 197, e do corpo anterior da migration anterior para 198 em diante.

**Regra: de trás para frente. Nunca pule um número e nunca volte a 195 com a 203 ainda aplicada.** Cada migration usa funções da anterior.
Todas rodam em `begin ... commit`, não apagam pedido, venda nem pagamento. Rodar com `psql -v ON_ERROR_STOP=1 -f <arquivo>`.

| Ordem | Arquivo | Desfaz | Depende de (precisa já ter voltado) | O que perde ao voltar |
|---|---|---|---|---|
| 1 | `210_voltar.sql` | rótulo do modo Aberto explícito (`p_modo_aberto`) | nada | o rótulo "Pedido pelo modo Aberto" volta a valer para qualquer nome vazio; o app novo sem a função de 6 argumentos repete a chamada sem o argumento |
| 2 | `209_voltar.sql` | pré-filtro de datas do histórico de vendas | 210 | volta a varrer a loja inteira a cada chamada (mais lento, mesmo resultado) |
| 3 | `208_voltar.sql` | função de varredura de estornos faltando | 209 | o job para de reenfileirar estorno que o gatilho engoliu (só registra o erro no log) |
| 4 | `207_voltar.sql` | recusas `pago` e `faturado` do cancelar item pelo KDS/senha antiga | 208 | volta a cancelar item de conta paga/faturada por essas duas funções; a função antiga volta à chave anônima |
| 5 | `206_voltar.sql` | cargo só da lista, `_ator_dono`, CHECK de cargo | 207 | volta a aceitar qualquer texto como cargo |
| 6 | `205_voltar.sql` | gerente não mexe no dono | 206 | gerente volta a poder trocar a senha do dono |
| 7 | `204_voltar.sql` | taxa/esgotar/fechar caixa por token, supervisor por senha | 205 | volta a confiar em uuid enviado; apaga a tabela `aprovacoes_caixa` (aprovações de supervisor, valem 24 h) |
| 8 | `203_voltar.sql` | histórico de vendas com sessão | 204 | volta a entregar PIN da mesa e custo à chave anônima |
| 9 | `202_voltar.sql` | rótulo "Pedido pelo modo Aberto" | 203 | ocorrências novas deixam de ter o rótulo (as já gravadas ficam) |
| 10 | `201_voltar.sql` | `sem_permissao` sem nome | 202 | a resposta volta a mostrar nome e cargo de quem digitou a senha |
| 11 | `200_voltar.sql` | pedido pago, esgotar pela matriz, nota autorizada | 201 | |
| 12 | `199_voltar.sql` | fila de estorno no ERP | 200 (e a 208, que usa a fila) | **apaga `integracao_estornos`**: conferir antes `select * from integracao_estornos where status <> 'ok'` |
| 13 | `198_voltar.sql` | pedido pending e data do pagamento | 199 | |
| 14 | `197_voltar.sql` | prova de quem chama (token e prova de senha) | 198 | apaga `provas_lancador` (provas de senha do modo Aberto, 30 dias); reabre F-15, F-17, F-18, F-21 |
| 15 | `196_voltar.sql` | `stores` só leitura, configuração e equipe com sessão | 197 | devolve a policy `allow_all_anon` em `stores` (F-20) |
| 16 | `195_voltar.sql` | funções antigas revogadas, leituras com sessão | 196 | reabre F-14, F-16, F-19 |

## Dependências entre as migrations

- 210 reescreve `cancelar_itens_v3` e `cancel_order_items_autorizado_secure` (corpos da 202/207). 209 reescreve a função da 203 (`fetch_sales_history_secure`); a 209 volta antes da 203. 203 usa `_sessao_estrita` (195) e `_sessao_da_loja` (nova). 204 usa `_sessao_ator`, `_ator_caixa`, `_ator_dono` (197). 205 usa `_sessao_dono`, `_sessao_gestao` (196).
- 208 usa a tabela `integracao_estornos` e o `integracao_baixas` (199 e 156). 206 reescreve funções da 196 e troca `_ator_dono` da 197. 207 reescreve funções da 197 e da 202.
- 200 e 202 reescrevem `cancelar_itens_v3` (193); 201, 202 e 207 reescrevem `cancel_order_items_autorizado_secure` (180).
- As funções de apoio (`_sessao_*`, `_ator_*`, `_usuario_da_sessao`) só são apagadas pela volta da migration que as criou, quando nenhuma migration posterior ainda está aplicada.

## Como foi conferido (copia local, 24/11/2026)

Banco `ntb_rb` restaurado do esquema da cópia local com 195 a 210 aplicadas; rodadas as 16 voltas na ordem acima; o `md5` do corpo e as permissões de
TODAS as funções do esquema `public` ficaram iguais às do dump de produção de 21/11/2026 (a única diferença é espaço em branco em `fetch_sales_history_secure`).
Depois, as 16 migrations reaplicadas em ordem deram um esquema idêntico ao da cópia local.
