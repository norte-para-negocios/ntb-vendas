# Publicar o Android 1.0.55 (ticket 09: tablet informa a própria versão)

Status: **código pronto, NADA publicado.** Tudo abaixo depende do OK do Joaquim (Regra nº 1, item 5).

## O que muda no app
- O app do Android passa a gravar a própria versão em `app_instances` (mesma tabela e mesmas colunas do Windows, migration 129, chave anon). **Sem migration nova.**
- Código: `lib/informeVersaoAparelho.ts`, ligado em `lib/impressaoDireta/aparelho.ts` (`iniciarMotorDoAparelho`, o mesmo ponto do login que liga o motor).
- Melhor esforço: roda sem ninguém esperar, tempo limite de 8 s, erro engolido. Se a tabela/rede falhar, o tablet segue igual. Independe de "este aparelho imprime".
- Avisa ao logar e a cada 5 min. Nome no painel: `Android-XXXXXX` (id aleatório guardado no aparelho). Versão vem do `<meta ntb-app-version>` (= `mobile/package.json`); build sem versão (`0.0.0-dev`) não informa.
- Painel (`/painel`, versões por loja): mostra os aparelhos Android que se registram; a lista manual (`lib/versoes-android-manual.ts`) vale só para a loja que ainda não tem aparelho informando.
- App antigo do tablet: não muda nada para ele (não grava, não lê nada novo; nenhuma função ou grant do banco foi tocada).

## Passos PENDENTES (só com OK do Joaquim, nesta ordem)
1. Subir a versão: `mobile/package.json` (`version`) e `mobile/android/app/build.gradle` (`versionCode` +1, `versionName "1.0.55"`). Atualizar `ANDROID_MAIS_NOVA` em `lib/versoes-android-manual.ts` SÓ depois de publicar.
2. Rodar o portão de compatibilidade contra a produção atual (ticket 04: app antigo do tablet) e conferir PASSOU. Nenhuma migration vai junto, então o resultado não deve mudar.
3. Gerar e publicar o APK pelo fluxo de release do ticket 07 (`mobile/scripts/publish-android.sh`, que confere o bundle antes). Não existe trava nova no servidor neste pacote.
4. Atualizar um tablet de teste (de preferência de uma loja fechada), fazer login e esperar até 1 min.
5. **Critério "tablet de teste aparece no painel":** abrir o painel de versões, conferir que aparece `Android-XXXXXX` na loja certa com a versão 1.0.55 e "visto há ..." recente. (Alternativa SQL, só leitura: `select machine, app_version, last_seen_at from app_instances where platform='android' order by last_seen_at desc;`)
6. Conferir que lançar pedido, imprimir e fechar conta no tablet seguem iguais.
7. Só então liberar para as lojas e, conforme cada loja atualizar, o painel preenche sozinho; remover da lista manual as lojas que já informam (opcional, a manual já é ignorada nelas).

## Plano de volta
Se algo estranho: o app antigo continua instalável (feed `ntb-vendas-android` com o `latest.json` anterior). O informe não altera dados de operação; as linhas `platform='android'` em `app_instances` são inofensivas (o gatilho da migration 188 só olha `platform='windows'`).
