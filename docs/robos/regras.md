# Regras de quem roda ou altera robôs do Vendas

Fonte única. Os briefs de agentes e os tickets apontam para este arquivo em vez de repetir o texto.

## Produção
- O robô só fala com `127.0.0.1` (cópia local). Qualquer outra URL: o robô recusa e sai com código 2.
- Escrever na produção, enviar nota real (SEFAZ) ou escrever no Omie: nunca. As travas `NTB_FISCAL_BLOQUEADO=1` e `NTB_OMIE_BLOQUEADO=1` ficam ligadas.
- Sem `.env.local` apontando para `127.0.0.1:54431`, o Vendas cai no banco de produção: `local.sh dev` recusa subir assim.
- `local.sh baixar` só lista (`ls`) e copia (`scp`) o backup noturno. Nenhum outro comando no servidor.

## Dados e segredos
- Dumps, cópias e `.local-data/` ficam fora do git. Certificados `.pfx` nunca são enviados nem commitados.
- Senhas: só em `.local-data/logins.txt`. O terminal e o chat mostram só o login (`local.sh usuarios`).
- Antes de commitar: `npm run check` (inclui gitleaks nos arquivos alterados).

## Código de robô
- Robô sai com código 1 quando há falha ou erro de execução, 2 quando recusa rodar, 0 só limpo (exceção: `robo:tudo`, onde falha do app não derruba o comando; ele sai 1 se faltou fase ou o reset não foi provado). O teste `scripts/testes/padroes-robo.test.ts` confere.
- Erro do próprio robô (timeout, tela que não abriu) vira falha de tipo `execucao`, nunca só um `log()`.
- Gabarito é independente do app: em centavos, dia em America/Sao_Paulo (`Intl`, sem `-3h` fixo), sem importar `lib/` do app.
- Robô não grava em `.env.local`; variáveis do simulador vão só no processo do robô.
- Falha do app que o robô achou NÃO se corrige no mesmo ticket: entra na lista do ticket 25 e o Joaquim escolhe a ordem.

## Ambiente
- Caminho com espaços: em worktree use `/usr/bin/git` direto (o proxy `rtk` quebra `git worktree repair`).
- Antes de uma rodada longa: `scripts/local/local.sh doctor` (disco, Docker, contêineres).
- Rodar só algumas fases do `robo:tudo`: `ROBO_TUDO_SO=conta,caixa npm run robo:tudo`.
- Log do servidor de desenvolvimento: `.local-data/dev.log`.
