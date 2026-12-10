#!/usr/bin/env bash
# Exige o PASSOU do mesmo commit antes de subir o web (ticket 06 do portão).
#   scripts/exigir-passou.sh [--commit SHA] [--base REF] [--criar-tag | --tag]
# Modo padrão (máquina de quem faz o push): confere o recibo do portão de deploy (scripts/.passou/deploy-<commit>.passou.json,
#   gravado por scripts/e2e/portao-deploy.sh só quando completo e sem falha) e, para cada migration nova ou mudada desde a base,
#   o recibo de scripts/publicar-migration.sh com o MESMO hash e com "aplicada": true (o recibo só nasce depois de aplicar).
#   Recibo de ensaio nunca vale. A base é, nesta ordem: --base REF; a última tag passou/<commit> que é ancestral do commit (assim a
#   conferência não some depois que a migration entra em origin/main); nenhuma outra (sem tag ancestral e sem --base, recusa: origin/main NÃO é mais usada, porque depois do merge a migration nova já está nela).
# --criar-tag: faz as conferências acima e cria a tag passou/<commit> (depois: git push origin passou/<commit>).
# --tag (servidor, no deploy.sh): só confere se a tag passou/<commit> existe E aponta para esse mesmo commit. Ver docs/portao/deploy-sh-diff.md.
# Sai 0 = pode subir, 1 = recusado, 2 = uso errado.
set -uo pipefail
REPO="${PASSOU_REPO:-$(cd "$(dirname "$0")/.." && pwd)}"
PASSOU_DIR="${PASSOU_DIR:-$REPO/scripts/.passou}"
COMMIT=""; BASE=""; MODO=recibo
uso() { echo "uso: $0 [--commit SHA(40 hex)] [--base REF] [--criar-tag|--tag]"; exit 2; }
while [ $# -gt 0 ]; do
  case "$1" in
    --commit)
      [ $# -ge 2 ] || uso
      [[ "$2" =~ ^[0-9a-f]{40}$ ]] || { echo "--commit precisa de um SHA completo (40 caracteres hexadecimais): '$2'"; exit 2; }
      COMMIT="$2"; shift 2 ;;
    --base)
      [ $# -ge 2 ] || uso
      case "$2" in ""|-*) echo "--base precisa de uma referência do git (não pode ser vazia nem começar com '-'): '$2'"; exit 2 ;; esac
      BASE="$2"; shift 2 ;;
    --criar-tag) MODO=criar; shift ;;
    --tag) MODO=tag; shift ;;
    *) uso ;;
  esac
done
g() { git -C "$REPO" "$@"; }
[ -n "$COMMIT" ] || COMMIT="$(g rev-parse HEAD)" || exit 2
recusa() { echo "RECUSADO: $*"; echo "Sem PASSOU, o deploy não sobe."; exit 1; }

if [ "$MODO" = tag ]; then
  ALVO_TAG="$(g rev-parse -q --verify "refs/tags/passou/$COMMIT^{commit}" 2>/dev/null)" || recusa "commit ${COMMIT:0:10} sem PASSOU (falta a tag passou/$COMMIT). Rode scripts/e2e/portao-deploy.sh e scripts/exigir-passou.sh --criar-tag na máquina de quem faz o push."
  [ "$ALVO_TAG" = "$COMMIT" ] || recusa "a tag passou/$COMMIT aponta para outro commit (${ALVO_TAG:0:10}): não vale."
  echo "PASSOU confirmado para o commit ${COMMIT:0:10} (tag)."; exit 0
fi

REC="$PASSOU_DIR/deploy-$COMMIT.passou.json"
[ -f "$REC" ] || recusa "commit ${COMMIT:0:10} sem PASSOU do portão de deploy (falta $REC)."
grep -q '"passou": *true' "$REC" || recusa "o recibo do portão de deploy não diz passou."
grep -q '"parcial": *true' "$REC" && recusa "o portão de deploy daquele commit foi PARCIAL: não vale."
grep -q "\"commit\": *\"$COMMIT\"" "$REC" || recusa "o recibo não é deste commit."

if [ -z "$BASE" ]; then
  # última tag passou/<sha> entre os ancestrais do commit (do mais novo para o mais antigo)
  TAGS_PASSOU="$(g for-each-ref --format='%(refname:strip=3)' refs/tags/passou/ 2>/dev/null)"
  if [ -n "$TAGS_PASSOU" ]; then BASE="$(g rev-list "$COMMIT" 2>/dev/null | grep -m1 -x -F -f <(printf '%s\n' "$TAGS_PASSOU") || true)"; fi
  # Sem tag ancestral NÃO se cai em origin/main: depois do merge a migration nova já está lá e sumiria da conferência.
  [ -n "$BASE" ] || recusa "nenhuma tag passou/* é ancestral do commit ${COMMIT:0:10}: sem base não dá para saber quais migrations são novas. Crie a tag inicial no commit que está no web (docs/portao/deploy-sh-diff.md) ou informe --base REF."
fi
g rev-parse -q --verify "$BASE^{commit}" >/dev/null || { echo "base $BASE não existe; informe --base REF"; exit 2; }
FALTA=0
while IFS= read -r f; do
  [ -n "$f" ] || continue
  case "$f" in supabase/migrations/*.pendente.sql) continue ;; supabase/migrations/*.sql) ;; *) continue ;; esac
  nome="$(basename "$f")"; h="$(g show "$COMMIT:$f" | shasum -a 256 | cut -d' ' -f1)"
  recibo="$PASSOU_DIR/migration-$nome-${h:0:12}.passou.json"
  if [ -f "$recibo" ] && grep -q "\"sha256\": *\"$h\"" "$recibo" && grep -q '"passou": *true' "$recibo" && grep -q '"aplicada": *true' "$recibo" && ! grep -q '"ensaio": *true' "$recibo"; then
    echo "  ok  $nome (recibo PASSOU, aplicada)"
  else
    echo "  FALTA recibo PASSOU com aplicada=true de $nome (hash ${h:0:12}). Publique por scripts/publicar-migration.sh $nome"; FALTA=1
  fi
done < <(g diff --name-only --diff-filter=AM "$BASE" "$COMMIT" -- supabase/migrations)
[ "$FALTA" -eq 0 ] || recusa "migration sem PASSOU neste commit."

if [ "$MODO" = criar ]; then
  if ! g rev-parse -q --verify "refs/tags/passou/$COMMIT" >/dev/null; then
    g tag "passou/$COMMIT" "$COMMIT" || recusa "não consegui criar a tag passou/$COMMIT (veja o erro acima). Sem a tag o servidor recusa o deploy."
  fi
  echo "Tag passou/$COMMIT criada. Envie com: git push origin passou/$COMMIT"
fi
echo "PASSOU confirmado para o commit ${COMMIT:0:10}."
