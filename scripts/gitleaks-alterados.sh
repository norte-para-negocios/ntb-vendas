#!/usr/bin/env bash
# Gitleaks só nos arquivos alterados (staged, não staged e novos). Uso: scripts/gitleaks-alterados.sh
# Usa o gitleaks do Mac se existir; senão, Docker (que só enxerga $HOME: copia os arquivos para uma pasta temporária sob $HOME).
set -euo pipefail
RAIZ="$(cd "$(dirname "$0")/.." && pwd)"
cd "$RAIZ"
ARQS=$( { /usr/bin/git diff --name-only --diff-filter=ACMR HEAD; /usr/bin/git ls-files --others --exclude-standard; } | sort -u)
[ -n "$ARQS" ] || { echo "gitleaks: nada alterado."; exit 0; }
TMP="$(mktemp -d "$HOME/.gl-tmp-vendas.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT
while IFS= read -r f; do [ -f "$f" ] && { mkdir -p "$TMP/$(dirname "$f")"; cp "$f" "$TMP/$f"; }; done <<< "$ARQS"
if command -v gitleaks >/dev/null; then
  gitleaks dir "$TMP" --no-banner
elif docker info >/dev/null 2>&1; then
  docker run --rm -v "$TMP:/repo" zricethezav/gitleaks:latest dir /repo --no-banner
else
  echo "gitleaks: nem o binário nem o Docker estão disponíveis. Instale com 'brew install gitleaks' ou ligue o Colima."; exit 1
fi
