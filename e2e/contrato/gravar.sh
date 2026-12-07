#!/usr/bin/env bash
# Grava o roteiro de UM robô: restaura o banco do instantâneo e roda o robô com o gravador ligado. Só 127.0.0.1 (as travas dos robôs recusam o resto).
# Pré-requisitos: scripts do banco (banco.sh preparar já rodou) e o Vendas DA VERSÃO que se quer gravar no ar em http://127.0.0.1:3108
# (para o 1.2.121: worktree do commit 104871d com .env.local da cópia, `next dev -p 3108 -H 127.0.0.1`).
# Uso: e2e/contrato/gravar.sh <rotulo> <robo.mts> [VAR=valor ...]    Ex.: e2e/contrato/gravar.sh conta-zz-pc conta.mts ROBO_LOJA=zz ROBO_TAMANHO=pc
set -euo pipefail
RAIZ="$(cd "$(dirname "$0")/../.." && pwd)"; cd "$RAIZ"
ROTULO="${1:?rótulo}"; ROBO="${2:?robô}"; shift 2
mkdir -p .local-data/contrato
SCRIPT="e2e/robo/$ROBO"; case "$ROBO" in */*) SCRIPT="e2e/$ROBO" ;; esac # 'contrato/extras.mts' = fora da pasta dos robôs
e2e/contrato/banco.sh restaurar
env TZ=America/Sao_Paulo NTB_GRAVAR_ROTULO="$ROTULO" NTB_GRAVAR_CONTRATO="$RAIZ/.local-data/contrato/$ROTULO.json" "$@" npx tsx "$SCRIPT" > ".local-data/contrato/$ROTULO.log" 2>&1 \
  && echo "robô $ROBO: saiu 0" || echo "robô $ROBO: saiu com código $? (divergência do app não impede gravar; ver .local-data/contrato/$ROTULO.log)"
ls -la ".local-data/contrato/$ROTULO.json"
