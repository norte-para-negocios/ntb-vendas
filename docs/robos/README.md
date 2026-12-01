# Cópia local de teste e robôs do Vendas

Detalhe de cada robô, das travas e da cópia local. Regras curtas de quem roda ou altera robô: `regras.md` (mesma pasta).

## Cópia local de teste (scripts/local, 21/11/2026)

Sobe no Mac uma cópia do Norte Vendas com a mesma montagem da produção, para testar SEM tocar em loja real. Padrão copiado do ERP
(`scripts/local/` do Norte ERP). Tudo em Docker (Colima): Postgres `ntb_vendas` (imagem `supabase/postgres`), PostgREST (o `rest-vendas`),
Realtime (`supabase/realtime`) e um nginx que faz o papel do Kong. **Não há GoTrue**: o Vendas não usa Supabase Auth, o login é por RPC no banco.

| Peça | Porta | Observação |
|---|---|---|
| Postgres | 127.0.0.1:54430 | banco `ntb_vendas` (usuário `supabase_admin`, senha em `.local-data/env`) |
| API (`/rest/v1`, `/realtime/v1`) | 127.0.0.1:54431 | é a `NEXT_PUBLIC_SUPABASE_URL` da cópia |
| Vendas (`next dev`) | 127.0.0.1:3108 | a cópia do ERP segue em 54420-54422 / 3107; as duas rodam juntas |

### Passo a passo

```bash
cd sistemas/norte-vendas   # ou o worktree
colima start --cpu 4 --memory 8 --disk 60     # só se o Docker estiver parado
scripts/local/local.sh subir                  # gera .local-data/env e o .env.local; sobe o banco
scripts/local/local.sh baixar                 # 1ª vez: copia o backup noturno do servidor (só ls + scp)
scripts/local/local.sh restaurar              # restaura, limpa segredos, cria os logins, semeia cenários, sobe API e Realtime (~10 s; o Realtime leva ~20 s a mais para aceitar conexões)
scripts/local/local.sh dev                    # Vendas em http://127.0.0.1:3108 (recusa subir se o .env.local não for o local)
scripts/local/local.sh usuarios               # lista os logins sem senha; as senhas ficam só em .local-data/logins.txt
scripts/local/local.sh resetar                # volta ao estado inicial (refaz o restore do dump já baixado)
scripts/local/local.sh foto                   # contagens das tabelas principais (compare antes/depois do reset)
scripts/local/local.sh conferir               # prova que o bundle servido NÃO fala com a produção
scripts/local/local.sh parar | status
```

Provas avulsas: `node scripts/local/testar-logins.mjs` (os 14 logins entram e senha errada não), `node scripts/local/provar-tempo-real.mjs`
(Realtime ponta a ponta), `node scripts/local/lancar-pedido-teste.mjs <slug> <mesa>` (lança um pedido para ver a tela de outro navegador mexer sozinha).

### Regras que não se negociam

- **`baixar` só faz `ls` + `scp`** de `/root/backups-diarios/vendas-AAAA-MM-DD.dump` (o backup noturno do `ntb_vendas`; NÃO é o `vendas-frio-*.dump`, que é outro
  banco). Depois confere com `pg_restore -l` que o dump é `ntb_vendas` (tem `stores`, `store_users`); se não for, apaga e para. Nenhum `pg_dump`, `docker exec` ou
  escrita no servidor, nunca, sem OK do Joaquim. Se algum dia o backup noturno sumir: parar e perguntar.
- **Risco de produção**: sem `.env.local`, o `lib/supabaseClient.ts` cai no fallback fixo = banco de PRODUÇÃO. O `local.sh dev` recusa subir sem o `.env.local` local e
  carrega as variáveis dele por cima do ambiente do terminal. `local.sh conferir` (`conferir-isolamento.mjs`) baixa páginas e todos os `.js` servidos e exige: a URL
  e a chave locais embutidas, e toda ocorrência de `testvendase` só como reserva do `||` (nunca escolhida). **Rode sempre que subir o `dev` numa máquina/worktree nova.**
  Não se pode grep cego por `testvendase`: ele aparece (como reserva) até no bundle correto.
- O dump, `.local-data/` e `.env.local` ficam fora do git (`/.local-data/` no `.gitignore`). Nunca ler nem commitar `documentos/certificados/` nem `.pfx`.
- A cópia tem dado real (vendas, clientes, CPF em nota): fica só no Mac.

### O que `limpar-segredos.sql` zera (roda a cada restore)

Certificados e senha do certificado, CSC/CSCID, chaves do Omie (`store_omie_secrets`), URL e chave do ERP (`store_ntb_estoque_secrets`), assinaturas de push,
convites e sessões reais (`sessoes_app`), **`public.tenants`/`public.extensions` (tabelas do Realtime da produção que moram no schema `public` e guardam o segredo JWT
e a conexão ao banco real)**, e troca por valor aleatório a senha de TODOS os `store_users`, `system_admins` e `universal_users` reais. `store_fiscal_config`: `ambiente=homologacao`
e `modelo_emissao_automatica=nenhuma` em todas as lojas. VAPID, destinos do relatório de auditoria (`AUDIT_*`), `NTB_FRIO_*` e `NTB_ESTOQUE_INTERNAL_URL` são variáveis de ambiente e
ficam vazias no `.env.local`, que também liga `DISABLE_FISCAL_RETRANSMISSAO=1`, `DISABLE_BAIXA_RETRY=1`, `DISABLE_BAIXA_CONFERE_INCERTO=1`. Fora do restore: schemas
`realtime`/`_realtime` (o Realtime local cria os dele), `bkp_*` e `norte_admin`.

### Travas de saída da cópia (ticket 14, `lib/bloqueioAmbiente.ts`)

O `.env.local` gerado liga `NTB_FISCAL_BLOQUEADO=1` e `NTB_OMIE_BLOQUEADO=1` (o `dev` recusa subir sem as duas e as força depois do `.env.local`). **Sem as
variáveis (produção) nada muda**: toda função devolve null e os testes de `scripts/testes/` seguem iguais. Pontos de saída e como cada um está coberto:

| Saída | Onde | Cobertura |
|---|---|---|
| Autorizar (`NFeAutorizacao4`) | `transmitirNota`, `lib/fiscal/soap.ts` (usada por `/api/fiscal/emitir` e pela retransmissão) | lança "emissão fiscal bloqueada neste ambiente" (sem `code` de rede, então NÃO cai em contingência); a rota ainda grava `fiscal_notas` `erro` com o motivo ANTES de baixar certificado/gastar numeração |
| Consultar situação da chave | `consultarSituacaoChave`, `soap.ts` (emitir e retransmissão) | idem |
| Cancelar | `transmitirEvento`, `lib/fiscal/cancelamento.ts` | idem |
| Inutilizar | `inutilizarNumeracao`, `lib/fiscal/inutilizacao.ts` (também `scripts/fiscal/inutilizar.ts`) | idem |
| Retransmitir contingência | `verificarNotasEmContingencia`, `lib/fiscal/retransmissao.ts` (job de 2 min) | volta sem tocar no banco nem na SEFAZ |
| Kit de contingência | `POST /api/fiscal/kit-contingencia` | 403 com o motivo, antes de ler corpo e banco (o kit entrega certificado e CSC) |
| Omie direto | `omieRequest`, `lib/omie/client.ts` (também `incluirNfceDireto`) | `OmieError` "Omie bloqueado neste ambiente", sem fetch |
| Envio da NFC-e ao Omie | `enviarNfceAutorizadaAoOmie`, `lib/omieEnvioServidor.ts` (também `scripts/fiscal/enviar-omie-notas.ts`) | devolve `erro` e grava `omie_status/omie_erro` na nota, sem ler o banco nem chamar |
| ERP (baixa, estorno, saldo, catálogo, fechamento, cancelar nota, criar produto/loja, locais) e frio-api | ~15 `fetch` em `lib/` e `app/api/` | guarda global (abaixo); só `http://127.0.0.1:3107` passa |
| Push (web-push), WhatsApp do relatório de auditoria, Cloudinary (cliente), telemetria do Next | `/api/push/send`, `lib/relatorioAuditoriaEnvio.ts`, `lib/api.ts` | `/api/push/send` recusa; o resto cai na guarda global (no navegador, o robô aborta) |

**Guarda global**: `instrumentation.ts` chama `instalarGuardaSaida()` quando uma trava está ligada e troca `fetch`, `http.request`, `http.get`, `https.request` e `https.get` do processo (https sempre recusado; http só para o Mac): só passam
`http://127.0.0.1` ou `localhost` nas portas 3107 (cópia do ERP), 3108 (o próprio Vendas) e 54431 (API local). `erp.norteparanegocios.com.br`, o IP do Contabo
(185.193.66.240), SEFAZ, Omie, frio-api e WhatsApp são recusados e anotados no log como `[guarda-saida]`. Os scripts avulsos de `scripts/` (rodados com `tsx`
fora do Next) não passam pelo `instrumentation.ts`: os de SEFAZ/Omie caem nas travas por função acima; os demais, não rode contra a cópia.
Testes: `scripts/testes/travasCopiaLocal.test.ts` (um por caminho, com espiões em `fetch`/`https.request`). `scripts/testes/guardaSaidaHttp.test.ts` cobre `http.request/get` e `https.get` (módulos falsos).

**Trava do robô**: `e2e/robo/trava.ts` + `trava-url.ts` (testes `*.test.ts` ao lado, `node --test e2e/robo/*.test.ts`). `verificarTravaLocal(raiz)` recusa se a URL
base não for `http://127.0.0.1|localhost:3108`, se o `.env.local` não tiver o Supabase local (54431) e as duas travas em 1, ou se o shell exportar variável que
sobrepõe o arquivo/desliga trava. `protegerNavegador(ctx, raiz, rodada, origemApp)` aborta no navegador toda requisição fora de 3108/54431 e `salvar()` grava a
lista em `.local-data/robo/<rodada>/externos-bloqueados.txt`. (Não há sonda de sessão como no ERP: o Vendas não tem GoTrue.)

### Robô de passeio (ticket 15, `e2e/robo/`, `npm run robo`)

Playwright (devDependency; nada muda no build nem em produção) entra na cópia local (3108) com dono, gerente, caixa, garçom e Master Admin nas 3 lojas, no PC (1366x768)
e no celular (390 px), e **só lê**: navega e inventaria os botões, nunca aperta um que grava. Herda a trava do ticket 14 (`e2e/robo/trava.ts`): sem URL local, sem `.env.local`
local com as duas travas ou com variável de shell divergente, não abre navegador; toda requisição fora de 3108/54431 é abortada e listada em `externos-bloqueados.txt`.

```bash
scripts/local/local.sh dev          # Vendas na 3108 (o robô não sobe nada)
npm run robo                        # passeio completo; ROBO_PARALELO=3 acelera; ROBO_SO=dono.sertao roda um login só (depuração)
npx tsx --test scripts/testes/*.test.ts e2e/robo/*.test.ts   # testes (visitas, relatório, trava)
```

- **Saída** em `.local-data/robo/<rodada>/` (fora do git): `falhas.md` (gravidade 1 conta errada/cadeado aberto > 2 trava/erro > 3 visual; loja, cargo, tamanho, tela, passo, esperado,
  mostrado, print), `inventario.md/json` (tela, botões, efeito "grava"/"leitura"), `prints/`, `resumo.json` (visitas feitas x esperadas, falhas por gravidade, sha256 da lista).
- **Número esperado de visitas calculado do código** (`e2e/robo/visitas.ts`): telas de operação (Caixa, Mesas, Balcão, Produção/KDS, Cardápio, Administração) filtradas por
  `lib/storeModules.ts` + permissões reais dos logins lidas do banco local (SELECT, só leitura), e as abas da Administração de `AREAS` (`lib/adminNav.ts`) com o cadeado de `abasBloqueadas`.
  Mais Painel Master e cardápio do cliente (`/c/[slug]`). Se uma aba nova entrar no app, o plano a pega sozinho.
- **O garçom entra como tela livre de Mesas** (papel `open`, `StoreModule.handleLogin`): o plano usa esse papel, não `waiter`. Nele, área trancada abre o painel "Só com login" (sem dados).
- **Cadeado**: o plano diz se cada área deve abrir, estar trancada ou ausente. Trancada que abre a tela ou pede dados novos (rotas REST que o polling em ociosidade não pedia) = falha grave `cadeado-aberto`.
- Espera a tela estabilizar (texto/botões/spinners iguais por 3 leituras de 0,4 s) por causa de Realtime e polling; máquina muito carregada: o login tem 2 tentativas de até 120 s e cada visita com erro de carga (tempo do banco 57014, rede local recusada) é refeita até 3 vezes; o que persiste na 3ª tentativa sai de `falhas.md` e vai para `ambiente-lento.md` (as refeitas ficam em `retentativas.txt`).
- Limites: Produção/KDS conta uma visita (a tela real vira "Produção" com abas por local, "Cozinha (KDS)" ou "Bar (KDS)"); as abas internas dos locais, modais e relatórios não são abertos. App Windows e Android ficam para uma rodada própria.

### Robô da conta do salão (ticket 16, `e2e/robo/conta*.ts`, `npm run robo:conta`)

Ao contrário do passeio (que só lê), este robô **GRAVA na cópia local** e só nela (mesma trava do ticket 14; sem ela não abre navegador). Faz pela tela, como garçom
(tela livre de Mesas, nome + senha), gerente e caixa, no PC (1366x768) e no celular (390 px), nas lojas ODARA, ZZ e Sertão: abre mesa, lança 2 rodadas de locais
diferentes (com opcional pago, promoção e preço por horário), cancela item, move item, troca de mesa, pede conta, "Liberar a mesa" (conta aguardando), recebe
(dividir igual, por pessoa, "Receber só a parte de", Crédito/PIX/Dinheiro com troco), passa os itens pela Produção (a conta só fecha com tudo entregue) e confere cada total.

```bash
scripts/local/local.sh foto > .local-data/foto-antes.txt   # estado inicial
npm run robo:conta                                         # ROBO_LOJA=zz|odara|sertao e ROBO_TAMANHO=pc|celular filtram (depuração)
scripts/local/local.sh resetar && scripts/local/local.sh foto   # a cópia volta ao dump + semente; comparar com a foto de antes
```

- **Gabarito independente** (`e2e/robo/conta-gabarito.ts`, testes `conta-gabarito.test.ts` com casos pequenos feitos à mão): função pura em centavos que NÃO importa `lib/calc.ts`
  nem chama RPC. Regras: preço = promoção ou preço, depois o MENOR com o preço por horário; adicionais somam (grupo "maior" cobra só o mais caro); item cancelado fora;
  desconto/cupom antes da taxa; taxa = % da loja (inválido = 10%) em centavos, meio centavo para cima; divisão igual = partes que somam o total (centavo sobrando nas últimas);
  divisão por pessoa = cada um paga o que consumiu + a taxa dele, a última absorve o centavo; troco só do dinheiro. As entradas (preços, horários, opcionais, config da
  loja) são lidas do banco local só com SELECT (`conta-dados.ts`).
- **Saída** em `.local-data/robo/<rodada>/`: `falhas-conta.md` (mesa, passo, esperado, mostrado, print; gravidade 1 = conta errada, 2 = erro do passo/trava), `passos-conta.md/json`
  (TODAS as conferências, também as que bateram), `resumo-conta.json`, `externos-bloqueados.txt`, `prints/`. As divergências **não são corrigidas aqui**: vão para a lista final (ticket 25).
- **Servidor** (uma vez por loja): preço adulterado dentro do item da `create_order_secure` (o servidor tem de gravar o preço do produto), `INSERT` direto em `order_items` com a chave
  pública (tem de ser recusado), o mesmo pedido enviado 2 vezes pela `create_order_v3` e o achado conhecido do pedido `pending` antigo reaproveitado (única escrita por SQL: envelhece o
  pedido que o próprio robô criou).
- **Fora do Mac**: o navegador aborta tudo menos 127.0.0.1:3108/54431 (só as fontes do Google tentam sair); `fiscal_notas` é contada antes e depois.
- **Limites**: o preço por horário só é conferido com o relógio real (happy hour 17h-19h, almoço 11h-15h): fora da janela o robô confere que vale o preço cheio; a janela em si é provada
  nos testes do gabarito. Cupom não tem tela (CUPOM_LIGADO=false) e o salão não tem desconto. As mesas 3 e 4 da semente da ZZ têm pedido `delivered` e aparecem como "Sem pedidos".
  A semente da ZZ guarda `service_fee_rate = 10` (o app trata valor acima de 1 como inválido e cai nos 10% de sempre; o gabarito faz o mesmo).

### Robô dos relatórios e do faturamento (ticket 20, `e2e/robo/fat-*.ts` + `faturamento.mts`, `npm run robo:faturamento`)

Entra como dono em cada loja (Sertão, ODARA, ZZ), lê Resumo, Histórico, Relatórios, Exceções e Notas fiscais, baixa o Excel (lido com `exceljs`) e o PDF (texto extraído com
`pdftotext -layout`) e compara tudo com o **gabarito**. Só LÊ as telas; as únicas escritas são o cenário da fase `cenario` (cópia local, trava do ticket 14): pedido `pending` antigo
pago hoje, pedido normal pago hoje e, na ZZ, uma emissão de nota pedida à rota real com a trava ligada (a nota nasce "não emitida"). Rode com o fuso do Brasil.

```bash
scripts/local/local.sh foto > .local-data/foto-antes.txt
TZ=America/Sao_Paulo npm run robo:faturamento              # ROBO_LOJA=zz|odara|sertao, ROBO_FASE=cenario,hist,rel,dias,resumo,exc,arq,notas, ROBO_MARCA=<ISO>
scripts/local/local.sh resetar && scripts/local/local.sh foto   # a cópia volta ao dump + semente; comparar com a foto de antes
```

- **Gabarito** (`fat-gabarito.ts`, testes `fat-gabarito.test.ts` com casos pequenos feitos à mão; `fat-dados.ts` lê SÓ as tabelas, sem RPC nem lib do Vendas): em centavos, conta = chave do
  pagamento, valor = soma das formas sem cortesia, taxa de serviço separada (o que passou dos itens, até a % da loja + 1 centavo, mais itens-taxa), item cancelado fora, dia e mês em
  America/Sao_Paulo. O dia da venda é o dia do PAGAMENTO (`pago_em`; senão o pedido mais antigo da conta; o que o robô da conta pagou depois da `ROBO_MARCA` vale a hora da última atualização).
  Entrega por dia/mês, por forma, por produto, por garçom e por operador, e o que o app mostra no mesmo recorte.
- **Telas** (`fat-telas.ts`, testes `fat-telas.test.ts` com amostras reais): funções puras que leem o texto de cada tela/PDF. O robô confere cada dia, cada mês, cada venda do Histórico,
  cada produto, cada pessoa do filtro "Quem lançou", as Exceções por operador e tipo, as contagens das Notas fiscais e o Excel (abas Painel, Formas de pagamento, Vendas, Itens).
- **Saída** em `.local-data/robo/<rodada>/`: `falhas-faturamento.md` (loja, tela, esperado, mostrado + decomposição: qual dia, conta ou produto puxa a diferença; ticket 25), `passos-faturamento.md/json`
  (todas as conferências, as que bateram também), `gabarito-<loja>.json`, `arquivos/` (Excel e PDF baixados) e `prints/`. Divergência NÃO é corrigida aqui. Diferença com explicação de regra
  (ex.: ticket com meio centavo, hora da venda com vários pedidos) é anotada como "REGRA" e não entra como falha.
- **Regras que o gabarito precisou conhecer** (não são erro do robô): a tela de um dia busca por `created_at` do dia e uma conta com pedidos em dias diferentes aparece inteira nos dois dias;
  o filtro Mês do Histórico compara o texto de `created_at` em UTC; "Pedidos de mesa" do Resumo conta também as contas zeradas; o bloco "Mesas × balcão" só aparece com mesa E balcão no período;
  o app agrupa produto com as mesmas opções em qualquer ordem; o ticket em reais arredonda meio centavo para baixo (ponto flutuante).

### Robô da impressão simulada (ticket 18, `e2e/robo/impressao*.ts|mts`, `npm run robo:impressao`)

Cadastra na ZZ da cópia impressoras de rede FALSAS (Cozinha, Bar, Chapa, Caixa; IPs de documentação `192.0.2.11-14`, sem agente: nada imprime) e mexe na configuração da cópia (fluxo `direct_print`,
configuração fiscal falsa, itens/pedidos já existentes envelhecidos em 5 h; tudo desfeito pelo `resetar`). Faz pela tela, como garçom, gerente e caixa (PC e celular; a Estação de Impressão roda no PC do caixa e o
celular "manda para o computador"), as ações do salão e confere, por ação, quantos papéis de cada tipo saíram na fila `print_jobs` e no navegador (`window.print`, `iframe.print`, `ntbPrinter` interceptados). Herda a trava do ticket 14.

```bash
scripts/local/local.sh foto > .local-data/foto-antes.txt
TZ=America/Sao_Paulo npm run robo:impressao     # ROBO_TAMANHO=pc|celular filtra (depuração); ~15 min nos dois tamanhos
scripts/local/local.sh resetar && scripts/local/local.sh foto
```

- **Gabarito** (`impressao-gabarito.ts`, testes `impressao-gabarito.test.ts`): função pura, sem importar `lib/print.ts` nem `lib/impressaoIdade.ts`. Tabela `PAPEIS_POR_ACAO` (3 itens de 3 locais = 3 pedidos; 2 itens do mesmo local = 1;
  cancelar item = 1 cancelamento; mover item e trocar mesa = 0; pedir conta = 1 comanda; Imprimir manual = +1; pagar = 1 comprovante e 0 cupom sem nota autorizada; fechar caixa = 1; abrir tela/F5/cair e voltar internet/trocar de aba/
  tempo real/aparelho novo = 0) e leitores do TEXTO do papel (pedido, comanda, comprovante, fechamento) comparados com a conta do ticket 16 (`conta-gabarito.ts`: itens, quantidades, subtotal, taxa, total, formas e troco).
- **Teto de idade**: aparelho com corte de ativação de 2 dias atrás vê itens de 3 h e de 65 min (nada imprime) e de 50 min (imprime 1 vez, não repete ao recarregar). Atenção: pedido da semente/robôs com menos de 60 min que um aparelho NOVO
  vê DEVE imprimir (é a regra); por isso o robô envelhece tudo que já existe antes de medir.
- **Saída** em `.local-data/robo/<rodada>/`: `falhas-impressao.md` (papel a mais/a menos/conteúdo diferente = gravidade 1, `impressao-divergente`; passo/erro do robô = 2), `passos-impressao.md/json` (todas as conferências), `papeis-impressao.json`
  (texto de cada papel que saiu), `resumo-impressao.json`, `externos-bloqueados.txt`, `prints/`. Divergência NÃO é corrigida aqui: vai para a lista final (ticket 25).
- **Limites**: cupom fiscal só prova o lado negativo (nota bloqueada = 0 cupom; o positivo exige nota autorizada, impossível com a SEFAZ bloqueada); "Este computador" só no PC; o agente de impressão (`print-agent`) e o app desktop nunca rodam; os papéis
  são o TEXTO enfileirado, não o desenho físico; o celular testado é o navegador a 390 px, não o APK.

### Robô do caixa e do fechamento (ticket 19, `e2e/robo/caixa*.ts|mts`, `npm run robo:caixa`)

**GRAVA na cópia local** (trava do ticket 14; sem ela não abre navegador). Nas 3 lojas, no PC e no celular: caixa abre turno (fundo R$ 100) e o gerente abre o PRÓPRIO turno (R$ 50) ao mesmo tempo; o garçom lança 4 mesas, o gerente cancela
1 item com senha (ticket 17) e passa tudo pela Produção ("entregue"); o caixa recebe com Dinheiro com troco, Crédito Visa + PIX e Débito Mastercard + Dinheiro com troco, registra sangria e suprimento; o gerente recebe a mesa 4 no turno dele.
Os dois fecham o caixa pela tela (o do caixa contando R$ 5,00 a menos, o do gerente certinho). Num 2º turno do caixa a internet do NAVEGADOR cai (`setOffline`, o banco segue de pé): venda e sangria ficam na fila do aparelho, o caixa fecha sem internet
(cópia do resumo + fila, `lib/offline/resumoTurno.ts`) e, ao voltar a internet, o robô confere que o turno fechou, que a sangria e as contas não duplicaram e que o servidor bate com o gabarito.

```bash
scripts/local/local.sh foto > .local-data/foto-antes.txt
TZ=America/Sao_Paulo npm run robo:caixa     # ROBO_LOJA=zz|odara|sertao, ROBO_TAMANHO=pc|celular, ROBO_SEM_OFFLINE=1 (pula a queda de internet)
scripts/local/local.sh resetar && scripts/local/local.sh foto
```

- **Gabarito** (`caixa-gabarito.ts`, testes `caixa-gabarito.test.ts` com casos pequenos feitos à mão): função pura em centavos que NÃO importa `lib/faturamento.ts`, `lib/caixaResumo.ts` nem chama RPC. Regras: turno só enxerga pagamento dele (turno e operador); forma = líquido
  (dinheiro menos o troco, que só sai do dinheiro); cortesia fora do vendido e do ticket; pagamento estornado sai de tudo; esperado na gaveta = fundo + dinheiro líquido + suprimento - sangria; diferença = contado - esperado; ticket médio meio centavo para cima;
  bandeira só em crédito/débito. O gabarito é montado do que o PRÓPRIO robô lançou (preços pelo gabarito do ticket 16), nunca do que o app mostra.
- **Maquininha do cartão** (migration 195; vale para `robo:conta` e `robo:caixa`): o robô lê `stores.maquininhas` da loja. Loja com 0 (ZZ, ODARA) lança o cartão como sempre; com 1 ela já vem marcada; com 2 ou mais (Sertão: GetNet e Rede) o robô clica numa maquininha da loja em cada pagamento de cartão, alternando entre elas, e o `robo:conta` ainda tenta lançar sem escolher para ver a tela recusar ("Escolha a maquininha antes de lançar o pagamento."). Depois confere `payment_details.methods[].acquirer` de cada cartão (`escolhaDeMaquininha` e `maquininhasDoPagamento` em `conta-gabarito.ts`). A chegada ao ERP como `maquininha` é coberta pelos testes de `lib/fechamentoFaturamento.ts`; o `robo:faturamento` não fala com o ERP.
- **Conferido por turno**: tela do fechamento (contas, total, ticket, 4 formas, cartões por bandeira, sangrias, suprimentos, esperado na gaveta, diferença ao vivo, total contado, faturamento destrinchado: itens, taxa, faturado, cancelados), PAPEL do fechamento (texto
  capturado da impressão do navegador ou da fila `print_jobs`, lido por seção em `lerSecoesDoPapel`), RPC `fetch_cash_shift_summary_secure` (SELECT) e o turno gravado (fechado, contado, diferença). Também que as contas de cada turno são só do operador dele.
- **Saída** em `.local-data/robo/<rodada>/`: `falhas-caixa.md` (loja, turno na coluna "tela", forma de pagamento no passo, esperado, mostrado; gravidade 1 = `caixa-divergente`), `passos-caixa.md/json` (todas as conferências), `papeis-fechamento.json` (texto de cada papel),
  `resumo-caixa.json`, `externos-bloqueados.txt`, `prints/`. Divergência NÃO é corrigida aqui: vai para a lista final (ticket 25).
- **Limites**: pagamento estornado/cortesia só nos testes do gabarito (a tela de mesa não estorna nem tem cortesia no roteiro); balcão e "reimprimir fechamento" do histórico não são percorridos; a impressora é a do navegador (não há agente nem impressora real); o celular testado é o
  navegador a 390 px, não o APK. Banco local sob carga pode derrubar o Postgres (código 2) ou fazer o app mostrar "Sem internet" sem queda: é ambiente (o robô espera a faixa sumir antes de fechar e refaz a rodada).

### Suíte inteira (ticket 25, `e2e/robo/tudo.mts`, `npm run robo:tudo`)

Roda TODOS os robôs na ordem certa, só na cópia local, e deixa a cópia no estado inicial. Demora horas: rode em segundo plano. Não escreve na produção: usa as mesmas travas de cada robô
(`verificarTravaLocal` antes de tudo, mais `local.sh conferir`), e nenhum comando daqui fala com o servidor.

```bash
npm run robo:tudo                                  # suíte inteira; saída em .local-data/robo/tudo-<id>/
ROBO_TUDO_ID=rodada2 npm run robo:tudo -- --comparar rodada1   # prova de repetição: compara a lista com a da rodada1
ROBO_TUDO_SO=conta,caixa npm run robo:tudo         # só essas fases (depuração; nomes: passeio, conta, permissoes, faturamento, impressao, caixa, erp, perdidas)
```

- **Ordem:** passeio, conta, permissões, faturamento, impressão, caixa, erp-ao-vivo e, por último, perdidas (Vendas x ERP sobre os dois dumps, restaurados num Postgres descartável na porta 54490 que some no fim).
- **Cada fase que grava começa de `local.sh resetar` + `foto` igual à foto inicial** (a lista não depende da ordem). No fim: `resetar` + `foto` (tem de bater), o Vendas sobe de novo como o `local.sh dev`
  (o `robo:erp` o deixa com variáveis do simulador) e a cópia do ERP também é resetada (só se a fase do ERP rodou; ela espera outro robô que esteja usando o ERP).
- **Navegador:** sem o Chromium do Playwright baixado, usa o Chrome do sistema (`ROBO_CANAL=chrome`, automático); nada é baixado.
- **Saída:** `resumo.md` (totais por gravidade, fases que não terminaram, reset provado, comparação), `lista.json` (uma assinatura por falha: robô, gravidade, loja, cargo, tamanho, tela e passo, sem valores, ids de pedido nem número de mesa),
  `<fase>.log` e, ao lado, a pasta de cada robô (`tudo-<id>-<fase>/`, com prints). Código de saída: 0 = suíte completa e cópia no estado inicial (as falhas do APP não derrubam o comando: são o produto);
  1 = faltou fase, reset não provado ou lista diferente da rodada comparada; 2 = recusou rodar (trava).
- **Repetição:** "mesma lista" = mesmo conjunto de assinaturas. Testes da parte pura: `e2e/robo/tudo-lista.test.ts`.
- A lista consolidada de falhas (ticket 25) está em `.scratch/plataforma-norte/lista-final-falhas-vendas-cozinha.md`. Corrigir só depois de o Joaquim escolher a ordem.

### Logins de teste (`.local-data/logins.txt`, senhas aleatórias, nunca no git nem no terminal)

Em cada loja (Sertão, ODARA, ZZ): `dono`, `gerente`, `caixa`, `garcom` (`<cargo>.<loja>@ntb-teste.local`), mais `master.teste` (Master Admin, entra em `/painel`) e
`universal@ntb-teste.local` (vê as lojas de teste). As contas reais continuam existindo com senha aleatória (preserva histórico e nomes da equipe).

### Limites e achados (ambiente, não falha do app)

- Fotos do cardápio (Storage) não vêm na cópia: imagem quebrada é ambiente.
- **Semente de teste, NÃO é retrato da produção.** `scripts/local/semear-cenarios.sql` roda no `restaurar`/`resetar` (depois da limpeza de segredos; nunca no dump nem na produção) e
  deixa a cópia = dump limpo + semente. O que ela faz: liga `kitchen_kds`/`bar_kds` e `order_flow=kds` no Sertão e na ODARA (na produção eles usam `direct_print`, sem KDS) e põe um
  pedido em preparo (cozinha e bar) em cada um; na ZZ (vazia no backup: 0 mesas, 0 pedidos, sem módulos) liga todos os módulos (Caixa, KDS), taxa de serviço de 10%, 20 mesas (Salão/Varanda),
  3 locais de preparo, 3 categorias e produtos de caso extremo (tudo com `[SEMENTE]` no nome), opcional obrigatório + adicionais múltiplos, promoção, produto esgotado e indisponível,
  produto-taxa percentual, cupom `SEMENTE10`, preço por horário (happy hour -20% na cerveja 17h-19h; pudim a R$ 10 no almoço), turno de caixa fechado de ontem e pedidos de cenário
  (mesa 1 em preparo/pronto, mesa 2 com item cancelado, mesa 3 com cupom, mesa 4 sem taxa de serviço, mesa 5 pizza com opcionais, balcão pago e balcão pendente). Reaplicável (apaga o
  que criou antes). O turno de caixa de hoje o robô abre pela tela.
- A tela de Mesas só abre depois de abrir o caixa do operador (turno), como em produção.
- O Cloudinary (upload de foto) e a Google Fonts são chamados do navegador: upload de foto de produto na cópia escreveria no Cloudinary real; não faça.
- Next infere a raiz do workspace pelo `package-lock.json` do `norte-vendas` quando o worktree fica dentro dele (aviso inofensivo no `dev`).
- O Realtime local usa o schema `_realtime`; a versão fixada é `supabase/realtime:v2.34.47` (a da produção não foi consultada, para não tocar no servidor).

### Simulador de SEFAZ e Vendas ligado ao ERP local (ticket 21, 21/11/2026)

- **Simulador de SEFAZ** (`e2e/robo/sefaz-simulada.ts`, ligado por `npm run robo:sefaz` ou pelo próprio robô): HTTP puro em `127.0.0.1:3109`, sem mTLS e sem internet. Autoriza a NFC-e
  (cStat 100, confere chave com DV, UF 29, modelo 65, CNPJ, assinatura, QR Code, total e pagamento), consulta a chave e registra o cancelamento (110111, cStat 135; o 2º dá 573; a mesma chave de novo dá 204, e mesmo número/série com chave diferente dá 539).
  O Vendas só o usa com `NTB_SEFAZ_SIMULADO=http://127.0.0.1:3109` no ambiente do processo (o `robo:erp` passa no spawn; não grava no `.env.local` e limpa o que rodadas antigas gravaram) **e** as duas travas do ticket 14 em 1 (`sefazSimulada()` em `lib/bloqueioAmbiente.ts`);
  sem a variável a NFC-e segue bloqueada e em produção nada disso existe. O certificado é descartável (`.local-data/sefaz-sim/zz.pfx`, autoassinado, só aceito dali).
  O kit de contingência e a inutilização continuam bloqueados mesmo com o simulador (`mensagemBloqueioFiscalEstrito`).
- **`npm run robo:erp`** (`e2e/robo/erp-ao-vivo.mts`) faz tudo sozinho a cada `resetar`, sem passo manual: confere/conserta o banco local do ERP (abaixo), grava a chave de teste dos dois lados
  (ERP `lojas.integracao_api_key` e `store_ntb_estoque_secrets` no Vendas, URL `http://127.0.0.1:3107`), gera o certificado, passa as 2 variáveis do simulador só no processo do Vendas
  que sobe como o `local.sh dev` (recusa sem as duas travas). Fases: `lojas` (ZZ e ODARA: ledger próprio; Sertão: fila do Omie com o Omie bloqueado; faturamento e NFC-e),
  `estorno` (cancelamento da nota e do item) e `queda` (ERP derrubado e congelado). `ROBO_FASE=` e `ROBO_LOJA=` filtram. Relatório em `.local-data/robo/<rodada>/erp-ao-vivo.md`.
- **Fase `queda`**: o robô sobe o Vendas com `DISABLE_BAIXA_RETRY=0`, `DISABLE_FISCAL_RETRANSMISSAO=0`, `BAIXA_RETRY_SO_LOJA=<ZZ>`, `BAIXA_RETRY_INTERVALO_MS=10000` e `BAIXA_ESTOQUE_TIMEOUT_MS=8000`
  (só nesta rodada e só no processo filho; o `.env.local` não muda; o job fiscal liga junto porque o de baixa exige os dois). ERP derrubado = conexão recusada = outbox `erro` retentável,
  reenviada pelo job quando o ERP volta, sem baixa em dobro. ERP congelado no meio (SIGSTOP) = `incerto`, que o job NÃO reenvia; o pedido abortado não grava nada no ERP (o gerente confere e reenvia).
- **Fase `incerto` (ticket 34)**: um proxy no lugar do ERP (porta 3107; o ERP de verdade sobe em 3111 só nesta fase) reproduz 502 com o ERP tendo processado, 502 sem chegar, demora além do prazo, conexão pendurada e resposta 200 sem a saída concluída. A baixa nunca fica `ok` na hora; depois de recuar o envio em 40 min na cópia local, o job confere no ERP (`GET .../status`) e fecha ok ou reenvia uma vez só. Sertão com Omie bloqueado: saída em Erro/OP na fila = `incerto`, não `ok`.
- **Banco local do ERP (a cópia, nunca a produção)**: o robô aplica, só no banco local e idempotente, `grant ... to service_role` no schema `public` e um índice único para cada
  `ON CONFLICT (...)` usado pelas funções do ERP. Numa cópia restaurada de um dump antigo faltavam esses grants e 61 tabelas estavam sem PK/unique (a baixa do Vendas falhava com
  "permission denied for schema public" e "no unique or exclusion constraint matching the ON CONFLICT"); com o dump atual o restore vem sadio e o ajuste não muda nada. A causa provável é
  o restore de um dump antigo (e `--no-owner --no-acl` no restore do banco `frio`); fica como achado para o ticket 25. O `local.sh` e o repositório do ERP não foram tocados.
- **Regras do código vistas ao vivo**: (1) só nota de PRODUÇÃO cancelada estorna a venda no ERP (`app/api/fiscal/cancelar`); em homologação só a nota é cancelada e a baixa fica; o robô prova o estorno
  pondo a ZZ em "produção" só contra o simulador local. (2) Loja de Omie (Sertão) com Omie bloqueado: nada no ledger próprio; cada item que não é serviço (tipo 09) grava 1 saída em `movimentos`
  com status Erro e item com estrutura vai para `vendas_integracao_fila` (Pendente); o Vendas marca a baixa `ok` ("o Estoque reenvia sozinho"). (3) Taxa de Serviço lançada pelo Vendas é item de serviço no ERP (sem estoque).
- **Fase `nota` (ticket 35, F-11 e F-12)**: (a) o fechamento da ZZ chega ao ERP ANTES de a nota autorizar (como na loja: baixa e emissão disparadas juntas); o job do Vendas reenvia o fechamento e o faturamento do ERP precisa acabar com a chave da nota (`vendas_proprio.nota_chave`). (b) NFC-e autorizada com `omie_status` vazio (o envio roda depois da resposta e some se o servidor reinicia): o job retoma e grava o resultado. A cópia local não tem Storage (sem XML), então ali o resultado é `erro` com o motivo; o envio em si (XML vira payload do Omie) é provado em `scripts/testes/omieReenvioNota.test.ts`. A ZZ vira `omie` só durante o passo e volta no fim.
- **Variáveis do job (ticket 35)**: `FECHAMENTO_NOTA_VARREDURA_HORAS` (padrão 48: até quando o job procura nota que autorizou depois do fechamento; para reprocessar o histórico, subir uma vez), `NOTA_OMIE_REENVIO_HORAS` (padrão 72) e `DISABLE_NOTA_OMIE_REENVIO=1` (desliga o reenvio de nota ao Omie).
- **Limites**: o PDF do cupom falha na cópia (sem Storage); o job de conferir incertos (`DISABLE_BAIXA_CONFERE_INCERTO`) fica desligado no `.env.local` e o robô o liga só na fase `incerto`; o `next dev` do ERP às vezes sai na 1ª vez só para mostrar um aviso de
  atualização do Next (o robô tenta de novo, até 3 vezes).
- **Tipos dos robôs**: o `tsconfig.json` da raiz exclui `e2e`, então o `tsc --noEmit` dele não olha os robôs. Para isso existe `e2e/robo/tsconfig.json` (ES2020, `allowImportingTsExtensions`,
  strict, noEmit; `e2e/robo/tipos-minimos.d.ts` dá o mínimo do `pg`, que não tem `@types`). Rode `npm run typecheck:robo` (precisa passar com 0 erros) junto de `npx tsc --noEmit`.
- **Saída dos robôs**: erro do robô (fase RPC/tela do `robo:permissoes`, cenário de conta/caixa/impressão, preparo, `create_order_secure` ≥ 300 do `robo:erp`, índice do banco do ERP que não criou) vira falha
  de tipo `execucao` (gravidade 2) no relatório; `robo:conta`, `robo:caixa`, `robo:impressao` e `robo:permissoes` saem com código 1 se houver qualquer falha (como `robo` e `robo:erp`), 0 só sem falhas.
- **Marca "cópia limpa"**: `scripts/local/limpar-segredos.sql` roda numa transação só (`begin; ... commit;`) e grava `ntb_local.copia_limpa` no fim. `local.sh subir` (com banco já cheio) e `dev` recusam sem a marca, e os robôs
  (`conectar` de `conta-dados.ts` e `lerContexto`) também ("rode `local.sh resetar`"). O restore recria o banco, então a marca só existe depois de uma limpeza completa.
