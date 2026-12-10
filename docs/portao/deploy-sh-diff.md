# Diff exato do deploy do web do Vendas (NÃO aplicado no servidor)

Servidor: Contabo, `/opt/ntb-vendas`. Nada foi lido nem alterado no servidor para escrever isto: o conteúdo atual abaixo vem da descrição que o Joaquim passou. **Antes de aplicar, conferir com `cat /opt/ntb-vendas/deploy.sh /root/deploy-seguro.sh` e refazer o diff com `diff -u` sobre a cópia real** (o patch abaixo usa como âncora a linha `git pull --ff-only`). Aplicar só com o OK do Joaquim, com a loja fechada, fazendo cópia dos dois arquivos antes.

## Conteúdo atual (reconstruído, a conferir)

`/opt/ntb-vendas/deploy.sh`:

```bash
exec /root/deploy-seguro.sh /opt/ntb-vendas ntb-vendas
```

`/root/deploy-seguro.sh` (esqueleto; nomes de variáveis e flags de cópia são suposição, a ordem é a descrita):

```bash
#!/usr/bin/env bash
set -euo pipefail
APP_DIR="$1"; SERVICO="$2"; BUILD_DIR="${APP_DIR}-build"
cd "$APP_DIR"
git pull --ff-only                      # <- aqui entra a trava
# copia para ${APP_DIR}-build, npm ci e npm run build lá dentro
# systemctl stop "$SERVICO"
# troca .next e node_modules por renomeação
# systemctl start "$SERVICO"
```

## Mudança proposta

Só o `deploy-seguro.sh` muda. `deploy.sh` fica igual. A trava só vale quando o serviço é `ntb-vendas` (o script pode ser usado por outros apps; não mexemos neles). Quem chamar `/root/deploy-seguro.sh` direto também passa pela trava, porque ela está no próprio script.

```diff
--- a/root/deploy-seguro.sh
+++ b/root/deploy-seguro.sh
@@ cd "$APP_DIR"
-git pull --ff-only
+if [ "$SERVICO" = "ntb-vendas" ]; then
+  # Portão de compatibilidade (Regra nº 1): só sobe commit com a tag passou/<commit>.
+  # Tudo ANTES de mexer na árvore, de copiar, de buildar e de parar o serviço.
+  git fetch --tags origin || { echo "RECUSADO: não consegui buscar commits e tags do origin."; exit 1; }
+  ALVO="$(git rev-parse -q --verify '@{u}^{commit}')" || { echo "RECUSADO: a branch não tem upstream."; exit 1; }
+  TAG_ALVO="$(git rev-parse -q --verify "refs/tags/passou/${ALVO}^{commit}" || true)"
+  if [ "$TAG_ALVO" != "$ALVO" ]; then
+    echo "RECUSADO: commit ${ALVO:0:10} sem PASSOU (falta a tag passou/${ALVO}, ou ela aponta para outro commit)."
+    echo "Nada foi alterado: o serviço segue no commit atual."
+    exit 1
+  fi
+  echo "PASSOU confirmado para o commit ${ALVO:0:10} (tag passou/${ALVO})."
+  git merge --ff-only "$ALVO"      # sobe exatamente o commit conferido, não o que estiver no topo na hora
+else
+  git pull --ff-only
+fi
```

## O que foi corrigido em relação ao texto antigo (`deploy-exigir-passou.md`)

1. **Ordem.** O texto antigo conferia depois do `git pull`. Com o pull já feito, um commit sem PASSOU já estava na árvore (e qualquer build manual seguinte o pegaria). Agora a conferência vem antes de mexer em qualquer coisa.
2. **De onde saem as tags.** O texto antigo fazia `git fetch --tags origin` só depois do pull. O servidor só enxerga `passou/*` depois de `git fetch --tags origin`; sem isso, a tag que alguém enviou nunca aparece e o deploy é recusado por engano. Agora o fetch vem primeiro e as tags lidas são as do `origin` (GitHub) para o commit `@{u}`.
3. **Commit exato.** O texto antigo conferia o `HEAD` pós-pull, que podia ser um commit empurrado entre a conferência e o build. Agora o `ALVO` é calculado uma vez, conferido, e o servidor sobe esse commit (`git merge --ff-only "$ALVO"`).
4. **O servidor não tem o checador.** `scripts/exigir-passou.sh` só chega à pasta depois do primeiro pull que o contém, então o servidor não pode depender dele na primeira vez. O bloco usa só comandos do `git`, e é equivalente a `exigir-passou.sh --tag --commit "$ALVO"`.
5. **Tag com nome certo e commit errado.** Existência da tag não bastava: `passou/<A>` apontando para o commit B passava. O bloco (e agora também `exigir-passou.sh --tag`) exige que a tag aponte para o mesmo commit do nome.
6. **Base da conferência de migrations (na máquina de quem faz o push).** `exigir-passou.sh` não cai mais em `origin/main` quando não acha tag `passou/*` ancestral: recusa e pede a tag inicial ou `--base`. Antes, depois do merge a migration 213 já estaria dentro de `origin/main` e sumiria da conferência.

Limites honestos: a tag prova que o checador rodou em quem fez o push; quem tem permissão de escrita no repositório ainda pode criar a tag à mão. A volta atrás é manual (`git checkout` do commit anterior + build) e não passa por este trecho; o commit `385968e` não tem tag e este script não sobe commit sem tag.

## Tag inicial (já criada, só local)

O commit que está no web hoje é `8755e37cadd318380cbaa9cc7e08ed01b0a996ad` (= `origin/main`). Sem uma tag nele, o primeiro deploy depois do merge seria recusado e a conferência de migrations não teria base. A tag anotada `passou/8755e37cadd318380cbaa9cc7e08ed01b0a996ad` foi criada **só no repositório local** (compartilhado pelas worktrees de `sistemas/norte-vendas`), à mão, porque `exigir-passou.sh --criar-tag` recusa: não existe recibo `deploy-8755e37...passou.json`. A prova é a do commit `8bcea32` (8755e37 + 3 linhas de teste em `scripts/e2e/fluxo-completo.mjs`): portão completo PASSOU em 08/12/2026, 97 conferências, 0 falhas, e o fluxo da ZZ contra o web publicado deu 95 passou, 0 falhou. A mensagem da tag registra isso.

Enviar (só com o OK do Joaquim, e antes do merge do PR ntb-vendas#2):

```bash
git push origin passou/8755e37cadd318380cbaa9cc7e08ed01b0a996ad
```

Ordem: (1) push da tag; (2) merge do PR; (3) em cada deploy novo, portão completo, `scripts/publicar-migration.sh` das migrations novas (a 213 inclusive, quando for a hora), `scripts/exigir-passou.sh --criar-tag` e `git push origin passou/<commit>`; (4) só então o deploy no servidor, com a trava acima.

## Provas (sem tocar produção)

- `scripts/testes/exigirPassouTag.test.ts`: `--tag` recusa commit sem tag; aceita com a tag (leve ou anotada); recusa tag que aponta para outro commit; sem tag inicial e sem `--base` recusa (não usa `origin/main`); depois do merge simulado a 213 continua "sem recibo" quando a base é a tag inicial.
- Prova manual num clone descartável do repositório real (merge da branch no 8755e37): `--tag` no 8755e37 passa; no commit do merge sem tag recusa; com recibo de deploy e a tag inicial, a 213 aparece como `FALTA recibo PASSOU com aplicada=true de 213_chave_por_loja_exigir_app_novo.sql` e a conferência recusa; com a base antiga (`origin/main`) a mesma conferência passava sem recibo; sem a tag inicial e sem `--base` recusa pedindo a tag.
