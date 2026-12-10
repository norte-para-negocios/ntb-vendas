# Diff exato do `/root/deploy-seguro.sh` (Vendas e ERP)

Conferido em 09/12/2026 lendo o servidor (só leitura, `cat`). Substitui as versões reconstruídas de `deploy-sh-diff.md`.

## O que o servidor tem hoje

- `/opt/ntb-vendas/deploy.sh` e `/opt/ntb-estoque/deploy.sh` são cada um uma linha: `exec /root/deploy-seguro.sh <pasta> <serviço>`. **Os dois usam o mesmo `/root/deploy-seguro.sh`**, então a mudança é num arquivo só.
- `/root/deploy-seguro.sh` faz `git pull --ff-only`, copia para `<app>-build`, `npm ci`, `npm run build`, para o serviço, troca `.next` e `node_modules` por renomeação e reinicia.
- O deploy do ERP é **agendado** (`/root/deploy-agendado-<commit>.sh`): faz `git fetch origin && git merge --ff-only <commit>` e depois `bash deploy.sh`. Ou seja, quando `deploy-seguro.sh` roda no ERP, o commit já está na árvore (o `git pull` não faz nada).
- Node no servidor: v24.23.0 (o verificador do ERP precisa de 22.18 ou mais novo).
- O servidor ainda **não tem nenhuma tag `passou/*`**; elas só chegam com `git fetch --tags` depois de enviadas ao GitHub.

## Diff proposto (só `/root/deploy-seguro.sh`)

```diff
 cd "$APP"
-git pull --ff-only
+case "$SVC" in
+  ntb-vendas)
+    # Vendas: só sobe o commit que tem a tag passou/<commit> apontando para ele.
+    git fetch --tags origin || { echo "RECUSADO: não consegui buscar commits e tags do origin."; exit 1; }
+    ALVO="$(git rev-parse -q --verify '@{u}^{commit}')" || { echo "RECUSADO: a branch não tem upstream."; exit 1; }
+    TAG_ALVO="$(git rev-parse -q --verify "refs/tags/passou/${ALVO}^{commit}" || true)"
+    if [ "$TAG_ALVO" != "$ALVO" ]; then
+      echo "RECUSADO: commit ${ALVO:0:10} sem PASSOU (falta a tag passou/${ALVO}, ou ela aponta para outro commit)."
+      echo "Nada foi alterado: o serviço segue no commit atual."; exit 1
+    fi
+    echo "PASSOU confirmado para o commit ${ALVO:0:10} (tag passou/${ALVO})."
+    git merge --ff-only "$ALVO"
+    ;;
+  ntb-estoque)
+    # ERP: o deploy agendado já fez o merge do commit; confere a ponte Vendas -> ERP antes de compilar.
+    git pull --ff-only
+    if ! bash scripts/portao/pre-deploy.sh; then
+      echo "RECUSADO: o ERP deste commit quebra uma rota que o Vendas em uso chama."
+      echo "O serviço segue no build atual (nada foi compilado nem parado). A árvore em $APP está no commit novo; para voltar: git reset --hard <commit anterior>."
+      exit 1
+    fi
+    ;;
+  *)
+    git pull --ff-only
+    ;;
+esac
 mkdir -p "$BUILD"
```

## Limites

- **Vendas:** a tag `passou/<sha>` é criada à mão por quem rodou o portão (`exigir-passou.sh --criar-tag`) e tem de ser enviada ao GitHub antes do deploy. Nada impede alguém de criar a tag sem rodar o portão: a proteção é de processo, não criptográfica.
- **ERP:** recusar o deploy deixa o serviço no build atual, mas a árvore já está no commit novo (o agendado fez o merge antes). Um novo `deploy.sh` roda a mesma conferência e recusa de novo.
- **Volta atrás** do deploy não passa por esse trecho e continua manual.
- O ERP só pode ter o deploy de madrugada e com OK do Joaquim, como sempre; esta mudança não altera horário nem OK.
