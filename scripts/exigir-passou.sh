#!/usr/bin/env bash
# Exige o PASSOU do mesmo commit antes de subir o web (ticket 06 do portão).
#   scripts/exigir-passou.sh [--commit SHA] [--base REF] [--criar-tag | --tag]
# Modo padrão (máquina de quem faz o push): confere o recibo do portão de deploy (scripts/.passou/deploy-<commit>.passou.json,
#   gravado por scripts/e2e/portao-deploy.sh só quando completo e sem falha) e, para cada migration nova ou mudada entre --base
#   (padrão origin/main) e o commit, o recibo de scripts/publicar-migration.sh com o MESMO hash. Recibo de ensaio nunca vale.
# --criar-tag: faz as conferências acima e cria a tag passou/<commit> (depois: git push origin passou/<commit>).
# --tag (servidor, no deploy.sh): só confere se a tag passou/<commit> existe. Ver docs/portao/deploy-exigir-passou.md.
# Sai 0 = pode subir, 1 = recusado, 2 = uso errado.
set -uo pipefail
REPO="${PASSOU_REPO:-$(cd "$(dirname "$0")/.." && pwd)}"
PASSOU_DIR="${PASSOU_DIR:-$REPO/scripts/.passou}"
COMMIT=""; BASE=""; MODO=recibo
while [ $# -gt 0 ]; do
  case "$1" in
    --commit) COMMIT="${2:-}"; shift 2 ;;
    --base) BASE="${2:-}"; shift 2 ;;
    --criar-tag) MODO=criar; shift ;;
    --tag) MODO=tag; shift ;;
    *) echo "uso: $0 [--commit SHA] [--base REF] [--criar-tag|--tag]"; exit 2 ;;
  esac
done
g() { git -C "$REPO" "$@"; }
[ -n "$COMMIT" ] || COMMIT="$(g rev-parse HEAD)" || exit 2
recusa() { echo "RECUSADO: $*"; echo "Sem PASSOU, o deploy não sobe."; exit 1; }

if [ "$MODO" = tag ]; then
  g rev-parse -q --verify "refs/tags/passou/$COMMIT" >/dev/null || recusa "commit ${COMMIT:0:10} sem PASSOU (falta a tag passou/$COMMIT). Rode scripts/e2e/portao-deploy.sh e scripts/exigir-passou.sh --criar-tag na máquina de quem faz o push."
  echo "PASSOU confirmado para o commit ${COMMIT:0:10} (tag)."; exit 0
fi

REC="$PASSOU_DIR/deploy-$COMMIT.passou.json"
[ -f "$REC" ] || recusa "commit ${COMMIT:0:10} sem PASSOU do portão de deploy (falta $REC)."
grep -q '"passou": *true' "$REC" || recusa "o recibo do portão de deploy não diz passou."
grep -q '"parcial": *true' "$REC" && recusa "o portão de deploy daquele commit foi PARCIAL: não vale."
grep -q "\"commit\": *\"$COMMIT\"" "$REC" || recusa "o recibo não é deste commit."

if [ -z "$BASE" ]; then BASE="origin/main"; fi
g rev-parse -q --verify "$BASE^{commit}" >/dev/null || { echo "base $BASE não existe; informe --base REF"; exit 2; }
FALTA=0
while IFS= read -r f; do
  [ -n "$f" ] || continue
  case "$f" in supabase/migrations/*.pendente.sql) continue ;; supabase/migrations/*.sql) ;; *) continue ;; esac
  nome="$(basename "$f")"; h="$(g show "$COMMIT:$f" | shasum -a 256 | cut -d' ' -f1)"
  recibo="$PASSOU_DIR/migration-$nome-${h:0:12}.passou.json"
  if [ -f "$recibo" ] && grep -q "\"sha256\": *\"$h\"" "$recibo" && grep -q '"passou": *true' "$recibo" && ! grep -q '"ensaio": *true' "$recibo"; then
    echo "  ok  $nome (recibo PASSOU)"
  else
    echo "  FALTA recibo PASSOU de $nome (hash ${h:0:12}). Publique por scripts/publicar-migration.sh $nome"; FALTA=1
  fi
done < <(g diff --name-only --diff-filter=AM "$BASE" "$COMMIT" -- supabase/migrations)
[ "$FALTA" -eq 0 ] || recusa "migration sem PASSOU neste commit."

if [ "$MODO" = criar ]; then
  g tag "passou/$COMMIT" "$COMMIT" 2>/dev/null || true
  echo "Tag passou/$COMMIT criada. Envie com: git push origin passou/$COMMIT"
fi
echo "PASSOU confirmado para o commit ${COMMIT:0:10}."
