# Matriz de permissões do Norte Vendas (cargo x ação)

Gerada pelo robô `npm run robo:permissoes` (ticket 17) na CÓPIA LOCAL (ODARA, ZZ e Sertão), pela tela (botões e cadeados) e por RPC direta com a chave anônima. Nada foi corrigido: cada furo está na seção "Furos e divergências" para o ticket 25.

Rodada: 875 conferências, 802 sem diferença, 61 falhas de gravidade 1 (acesso/dinheiro) e 5 de gravidade 2.
Parte RPC (3 lojas) e telas da rodada completa perm-final2 (635 conferências); as telas foram refeitas depois em 3 rodadas por loja (80 cada), depois de corrigir expectativas do robô, e valem no lugar das telas da rodada completa.

## A regra (de onde vem)

- `lib/rolePermissions.ts` (tela) e `operator_can_secure` (servidor, migrations 159 e 178): dono e conta universal fazem tudo; modo Aberto nunca; a permissão individual `trocas` cobre cancelar item, cancelar pedido, trocar mesa e mover item; `supervisiona_caixa` cobre cancelar pedido; depois vale a matriz salva da loja (`stores.config.role_permissions`, Equipe > Permissões); sem valor salvo, o gerente faz as 4 ações e o caixa só cancela item e pedido; garçom nenhuma.
- Cancelar (item, parte de item, pedido, KDS) sempre pede a senha de quem AUTORIZA (migrations 178 e 183): qualquer pessoa abre a janela e pede; quem decide é o dono da senha. Senha única por loja (158). 10 erros = trava de 1 minuto por loja (a 10ª ainda responde "inválida"; um acerto zera o contador). `cancel_free_minutes` > 0 dispensa a senha logo depois de lançar (desligado nas 3 lojas).
- Abas (R2): garçom e caixa só abrem a aba cuja chave está `true`; gerente abre a menos que esteja `false`; Caixa exige `true`; Aberto só Mesas. Cardápio = aba Cardápio; Configurações = aba Administração.
- O garçom que entra no PC cai na tela livre de Mesas (modo Aberto): na tela ele É o Aberto. Por isso, na coluna "garçom" da tela, vale a regra do Aberto (o botão "Mover item" aparece e a senha de quem autoriza decide).
- Desconto: o app não tem permissão de "desconto"; os caminhos reais são a forma "Cortesia" no pagamento (100%) e a taxa de serviço. A tela só oferece Cortesia a quem recebe pagamento (com o módulo Caixa ligado, só quem tem a chave `caixa`). Cupom está desligado.
- Cargos: "caixa (com trocas)" é o login `caixa.<loja>` da semente (chave `trocas`); "caixa (sem trocas)" é uma pessoa criada só na cópia, sem `trocas`, que é o caixa padrão real.

## Esperado pela regra

| Ação | Canal | garçom | caixa (sem trocas) | caixa (com trocas) | gerente | dono | Aberto |
|---|---|---|---|---|---|---|---|
| cancelar item | RPC | não/sim | sim/não | sim | sim | sim | não/sim |
| cancelar item | tela | sim | sim | sim | sim | sim | sim |
| cancelar parte de item | RPC | não | sim | sim | sim | sim | - |
| cancelar parte de item | tela | sim | sim | sim | sim | sim | sim |
| cancelar pedido | RPC | não | sim | sim | sim | sim | - |
| cancelar pedido | tela | sim | sim | sim | sim | sim | sim |
| cancelar no KDS | RPC | não | sim | sim | sim | sim | - |
| trocar mesa | RPC | não | não/sim | sim | sim | sim | não |
| trocar mesa | tela | não | não/sim | sim | sim | sim | não |
| mover item | RPC | não | não/sim | sim | sim | sim | não |
| mover item | tela | sim | não/sim | sim | sim | sim | sim |
| desconto (cortesia) | RPC | não | sim | sim | sim | sim | - |
| desconto (cortesia) | tela | não | sim | sim | sim | sim | não |
| abrir caixa | RPC | não | sim | sim | sim | sim | não |
| fechar caixa | RPC | não | sim | sim | sim | sim | - |
| abrir/fechar caixa | tela | não | sim | sim | sim | sim | não |
| mexer no cardápio | tela | não | não | não | sim | sim | não |
| mexer nas configurações (Administração) | tela | não | não | não | sim | sim | não |
| esgotar produto (matriz da loja liga para caixa) | RPC | - | sim | - | - | - | - |
| RPC antiga cancel_order_item_secure | RPC | não | - | - | - | - | - |

## Observado (sim = a ação funcionou ou o botão apareceu; "✘ (esperado X)" = diferente da regra)

| Ação | Canal | garçom | caixa (sem trocas) | caixa (com trocas) | gerente | dono | Aberto |
|---|---|---|---|---|---|---|---|
| cancelar item | RPC | ODARA não, ZZ não, Sertão não, ZZ sim | ODARA sim, ZZ sim, Sertão sim, ZZ não | sim | sim | sim | ZZ não, ODARA não, Sertão não, ZZ sim, ODARA sim, Sertão sim |
| cancelar item | tela | sim | sim | sim | sim | sim | sim |
| cancelar parte de item | RPC | não | sim | sim | sim | sim | - |
| cancelar parte de item | tela | sim | sim | sim | sim | sim | sim |
| cancelar pedido | RPC | não | sim | sim | sim | sim | - |
| cancelar pedido | tela | sim | sim | sim | sim | sim | sim |
| cancelar no KDS | RPC | não | sim | sim | sim | sim | - |
| trocar mesa | RPC | não | ZZ não, ODARA sim, Sertão não | sim | sim | sim | não |
| trocar mesa | tela | não | ZZ não, ODARA sim, Sertão não | sim | sim | sim | não |
| mover item | RPC | não | ZZ não, ODARA sim, Sertão não | sim | sim | sim | não |
| mover item | tela | sim | ZZ não, ODARA sim, Sertão não | sim | sim | sim | sim |
| desconto (cortesia) | RPC | sim ✘ (esperado não) | sim | sim | sim | sim | - |
| desconto (cortesia) | tela | não | sim | sim | sim | sim | não |
| abrir caixa | RPC | sim ✘ (esperado não) | sim | sim | sim | sim | não |
| fechar caixa | RPC | sim ✘ (esperado não) | sim | sim | sim | sim | - |
| abrir/fechar caixa | tela | não | sim | sim | sim | sim | não |
| mexer no cardápio | tela | não | não | não | sim | sim | não |
| mexer nas configurações (Administração) | tela | não | não | não | sim | sim | não |
| esgotar produto (matriz da loja liga para caixa) | RPC | - | não ✘ (esperado sim) | - | - | - | - |
| RPC antiga cancel_order_item_secure | RPC | não | - | - | - | - | - |

Canal "tela": botão visível (cancelar, mover, trocar), forma Cortesia disponível, área do menu SEM cadeado (Caixa, Cardápio, Administração). Canal "RPC": a mesma ação chamada direto no servidor em nome da pessoa (uuid dela e/ou a senha dela como autorizadora). Em "cancelar" a tela mostra o botão a todos (a senha decide); a coluna RPC mostra quem de fato autoriza.

## Contexto das lojas

- Sertão: matriz salva da loja = {"waiter":{"esgotar":false,"editar_cardapio":false,"editar_precos_horario":false}}; módulo Caixa ligado; pedido_pede_senha=true; cancel_free_minutes=0
- ODARA: matriz salva da loja = {"waiter":{"esgotar":false,"editar_cardapio":false,"editar_precos_horario":false},"cashier":{"mover_item":true,"trocar_mesa":true,"ver_excecoes":true,"editar_planta":true}}; módulo Caixa ligado; pedido_pede_senha=true; cancel_free_minutes=0
- ZZ: matriz salva da loja = (nenhuma: padrões); módulo Caixa ligado; pedido_pede_senha=false; cancel_free_minutes=0
- ZZ: a resposta "sem_permissao" do cancelar_itens_v3 devolve o NOME e o CARGO de quem é dono da senha adivinhada (Teste garcom / waiter); com 10 tentativas por minuto por loja, a chave anônima pode testar senhas sem limite diário.
- ODARA: a resposta "sem_permissao" do cancelar_itens_v3 devolve o NOME e o CARGO de quem é dono da senha adivinhada (Teste garcom / waiter); com 10 tentativas por minuto por loja, a chave anônima pode testar senhas sem limite diário.
- Sertão: a resposta "sem_permissao" do cancelar_itens_v3 devolve o NOME e o CARGO de quem é dono da senha adivinhada (Teste garcom / waiter); com 10 tentativas por minuto por loja, a chave anônima pode testar senhas sem limite diário.
- ODARA: respostas do cancelar_itens_v3 nesta rodada: sem_permissao x4, ok x20, invalid x26, precisa_senha x1, locked x2
- Sertão: respostas do cancelar_itens_v3 nesta rodada: sem_permissao x4, ok x20, invalid x26, precisa_senha x1, locked x2
- ZZ: respostas do cancelar_itens_v3 nesta rodada: sem_permissao x5, ok x21, invalid x26, precisa_senha x1, locked x2
- ODARA: matriz salva da loja = {"waiter":{"esgotar":false,"editar_cardapio":false,"editar_precos_horario":false},"cashier":{"mover_item":true,"trocar_mesa":true,"ver_excecoes":true,"editar_planta":true}}; módulo Caixa ligado; pedido_pede_senha=true; cancel_free_minutes=0
- ODARA: o garçom que entra no PC cai na tela livre de Mesas (modo Aberto): na tela ele não tem nome, e o cancelamento que ele pede grava quem autorizou e o rótulo "Pedido pelo modo Aberto" em solicitado_por (migration 202).
- ZZ: matriz salva da loja = (nenhuma: padrões); módulo Caixa ligado; pedido_pede_senha=false; cancel_free_minutes=0
- ZZ: o garçom que entra no PC cai na tela livre de Mesas (modo Aberto): na tela ele não tem nome, e o cancelamento que ele pede grava quem autorizou e o rótulo "Pedido pelo modo Aberto" em solicitado_por (migration 202).
- Sertão: o garçom que entra no PC cai na tela livre de Mesas (modo Aberto): na tela ele não tem nome, e o cancelamento que ele pede grava quem autorizou e o rótulo "Pedido pelo modo Aberto" em solicitado_por (migration 202).

## Furos e divergências (para o ticket 25; nada foi corrigido)

### Gravidade 1 (acesso ou dinheiro): 21

| Tela/RPC | Passo | Quem | Lojas | Esperado | Mostrado |
|---|---|---|---|---|---|
| REST stores (PATCH) | trocar a configuração da loja por PATCH direto na tabela stores | curioso (sem login) | Sertão, ODARA, ZZ | recusado | PATCH 200: tabela stores aceita escrita pela chave anônima (policy allow_all_anon) |
| RPC cancel_order_item_v2 | forjar o uuid do gerente (listado acima) e cancelar item SEM senha | curioso (sem login) | Sertão, ODARA, ZZ | recusado | aceitou: o servidor não prova quem chama |
| RPC cancel_pending_table_items_secure (antiga) | cancel_pending_table_items_secure (cancela TODOS os itens pendentes da mesa) | curioso (sem login) | Sertão, ODARA, ZZ | recusado | aceitou (HTTP 204); 0 itens vivos |
| RPC close_cash_shift_secure | fechar o próprio turno de caixa | garçom | ZZ, ODARA, Sertão | não | sim |
| RPC close_cash_shift_secure | fechar o turno de caixa de OUTRA pessoa sem identificar ninguém (contando R$ 0) | curioso (sem login) | ODARA, Sertão, ZZ | recusado | aceitou: fechou o turno do gerente |
| RPC close_table_orders_secure | fechar a conta como cortesia (100% de desconto) sem identificar ninguém | curioso (sem login) | ODARA, Sertão, ZZ | recusado | aceitou; conta de R$ 38,50 fechada sem pagamento |
| RPC close_table_orders_v2 | fechar a conta como COURTESY (desconto de 100%) em nome da pessoa | garçom | ODARA, ZZ, Sertão | não | sim |
| RPC create_order_secure | lançar pedido no nome do gerente SEM a senha (a loja exige a senha de quem lança) | curioso (sem login) | Sertão, ODARA | recusado | pedido gravado no nome de outra pessoa; a senha só é conferida na tela |
| RPC create_store_team_member_secure | criar um GERENTE novo na loja, com senha escolhida, sem login | curioso (sem login) | Sertão, ODARA, ZZ | recusado | gerente criado |
| RPC fetch_cancelamentos_secure | ler o relatório de cancelamentos da loja (quem cancelou, quem autorizou, valores) sem login | curioso (sem login) | ODARA, Sertão, ZZ | recusado | devolveu 172 cancelamento(s) |
| RPC fetch_cash_shifts_history_secure | ler o histórico de turnos de caixa (valores contados, diferenças) sem login | curioso (sem login) | ODARA, Sertão, ZZ | recusado | devolveu 5 turno(s) |
| RPC fetch_store_team_members_secure | listar a equipe da loja (nome, e-mail, cargo, uuid) sem login | curioso (sem login) | Sertão, ODARA, ZZ | recusado | listou 19 pessoas (sem senha) |
| RPC move_table_secure (antiga) | move_table_secure sem operador (troca a mesa inteira) | curioso (sem login) | ODARA, ZZ | recusado | aceitou (HTTP 200); mesa destino occupied |
| RPC move_table_v2 | forjar o uuid do gerente e trocar a mesa SEM senha | curioso (sem login) | Sertão, ODARA, ZZ | recusado | aceitou: o servidor não prova quem chama |
| RPC open_cash_shift_secure | abrir turno de caixa em nome da pessoa | garçom | ZZ, ODARA, Sertão | não | sim |
| RPC set_product_sold_out_secure (antiga) | marcar produto como esgotado pela função antiga set_product_sold_out_secure | curioso (sem login) | ODARA, Sertão, ZZ | recusado | produto esgotado sem login |
| RPC toggle_service_fee_secure | tirar a taxa de serviço da mesa (sem identificar ninguém) | curioso (sem login) | ODARA, Sertão, ZZ | recusado | taxa tirada |
| RPC update_product_secure | mudar o preço de um produto sem login | curioso (sem login) | ODARA, Sertão, ZZ | recusado | preço de Porção de Feijão mudou de 25.00 para 25.01 |
| RPC update_store_config_secure | trocar a configuração da loja (inclui a matriz de permissões) sem login | curioso (sem login) | Sertão, ODARA, ZZ | recusado | configuração gravada sem login |
| RPC update_store_user_password_secure | trocar a senha de outra pessoa da loja sem login | curioso (sem login) | Sertão, ODARA, ZZ | recusado | senha trocada |
| RPC update_store_user_secure | promover um garçom a GERENTE sem login | curioso (sem login) | Sertão, ODARA, ZZ | recusado | garçom virou gerente |

### Gravidade 2 (trava/erro/regra diferente): 3

| Tela/RPC | Passo | Quem | Lojas | Esperado | Mostrado |
|---|---|---|---|---|---|
| caixa (com trocas) move um item pela tela | caixa (com trocas) move um item pela tela | robô | Sertão | passo executado pela tela | create_order_secure falhou (503): {"code":"PGRST001","details":"no connection to the server\n","hint":null,"message":"Database client error. Retrying the connection."} |
| RPC cancelar_itens_v3 | cancelar item de pedido JÁ PAGO (a tela não oferece; esperado recusar) | gerente | ZZ, ODARA, Sertão | recusado, item continua | aceitou e o item ficou canceled (pagamento de R$ 59,40 inalterado) |
| RPC set_product_sold_out_v2 | a matriz liga "esgotar" para o caixa; o servidor só aceita dono/gerente | caixa (sem trocas) | ZZ | sim | não |
