#!/usr/bin/env bash
# PORTÃO DE MIGRATION: o app que está na loja continua fazendo tudo igual depois desta migration?
# Uso: scripts/portao/portao-migration.sh <migration.sql> [--volta[=arquivo.sql]] [--versoes=arquivo.json] [--android=manual|nenhum] [--so=<roteiro>] [--sem-antiga] [--permitir-sem-contrato] [--relatorio=arq.json]
# Roda SÓ na cópia local do banco (127.0.0.1:54430/54431). Nunca toca a produção. Saída: PASSOU (0) ou REPROVOU (1); 2 = não rodou.
# Pré-requisitos: Docker/Colima no ar, cópia local subida (scripts/local/local.sh) e e2e/contrato/banco.sh refazer já feito (instantâneo do backup noturno da produção, de no máximo 24 h).
set -euo pipefail
RAIZ="$(cd "$(dirname "$0")/../.." && pwd)"; cd "$RAIZ"
[ -n "${1:-}" ] && [ -f "$1" ] || { echo "Uso: $0 <migration.sql> [opções]"; exit 2; }
exec env TZ=America/Sao_Paulo npx tsx e2e/contrato/portao.mts "$@"
