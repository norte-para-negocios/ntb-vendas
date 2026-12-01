#!/usr/bin/env bash
# Checagem única antes de commitar. Uso: scripts/check.sh [--rapido]   (--rapido = sem a suíte de testes, usado pelo pre-commit)
set -euo pipefail
cd "$(cd "$(dirname "$0")/.." && pwd)"
echo "== tsc (app)";            npx tsc --noEmit
echo "== tsc (robôs)";          npm run -s typecheck:robo
echo "== padrões dos robôs";    npx tsx --test scripts/testes/padroes-robo.test.ts
if [ "${1:-}" != "--rapido" ]; then
  echo "== testes";             npx tsx --test scripts/testes/*.test.ts e2e/robo/*.test.ts
fi
echo "== gitleaks (alterados)"; scripts/gitleaks-alterados.sh
echo "check: OK"
