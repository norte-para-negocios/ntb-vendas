#!/usr/bin/env bash
# Contrato e tag de versão do release (ticket 07 do portão de compatibilidade). Usado por scripts/release-apps.sh.
#   scripts/release-contrato.sh arquivo  <windows|android> <versao>        imprime o caminho esperado do contrato
#   scripts/release-contrato.sh conferir <windows|android> <versao>        exit 1 se não houver contrato válido da versão
#   scripts/release-contrato.sh tag      <windows|android> <versao> [commit]   cria a tag local (app-<v> / android-<v>); NUNCA dá push
# RELEASE_TAG_PREFIXO (ex.: "ensaio/") vai antes do nome da tag; o ensaio usa isso para não criar tag oficial.
set -u
cd "$(dirname "$0")/.."
CMD="${1:-}"; PLAT="${2:-}"; VER="${3:-}"
[ -n "$CMD" ] && [ -n "$VER" ] || { echo "uso: $0 <arquivo|conferir|tag> <windows|android> <versao> [commit]"; exit 2; }
case "$PLAT" in
  windows) ARQ="contratos/vendas-$VER.json"; TAG="app-$VER";;
  android) ARQ="contratos/android-$VER.json"; TAG="android-$VER";;
  *) echo "plataforma deve ser windows ou android"; exit 2;;
esac
TAG="${RELEASE_TAG_PREFIXO:-}$TAG"
case "$CMD" in
  arquivo) echo "$ARQ";;
  conferir)
    [ -f "$ARQ" ] || { echo "  FALTA   contrato $PLAT $VER: $ARQ não existe (grave com e2e/contrato/gravar.sh antes do release)"; exit 1; }
    ERRO="$(node -e '
      const [arq, plat, ver] = process.argv.slice(1)
      let c; try { c = JSON.parse(require("fs").readFileSync(arq, "utf8")) } catch (e) { console.log("JSON inválido: " + e.message); process.exit(0) }
      if (c.plataforma !== plat) console.log("plataforma do contrato é " + c.plataforma + ", esperado " + plat)
      else if (c.appVersao !== ver) console.log("appVersao do contrato é " + c.appVersao + ", esperado " + ver)
      else if (!/^[0-9a-f]{40}$/.test(c.commit || "")) console.log("commit do contrato ausente ou inválido")
    ' "$ARQ" "$PLAT" "$VER")"
    [ -z "$ERRO" ] || { echo "  FALTA   contrato $PLAT $VER inválido ($ARQ): $ERRO"; exit 1; }
    COMMIT="$(node -e 'process.stdout.write(String(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).commit))' "$ARQ")" || { echo "  FALTA   contrato $PLAT $VER inválido ($ARQ): não consegui ler o commit"; exit 1; }
    git merge-base --is-ancestor "$COMMIT" HEAD 2>/dev/null || { echo "  FALTA   contrato $PLAT $VER inválido ($ARQ): commit ${COMMIT:0:7} não está no histórico do commit atual"; exit 1; }
    echo "  PASSOU  contrato $PLAT $VER ($ARQ, gravado no commit ${COMMIT:0:7})";;
  tag)
    ALVO="$(git rev-parse --verify -q "${4:-HEAD}^{commit}")" || { echo "commit ${4:-HEAD} não existe"; exit 1; }
    if git rev-parse -q --verify "refs/tags/$TAG" >/dev/null; then
      ATUAL="$(git rev-parse "refs/tags/$TAG^{commit}")"
      [ "$ATUAL" = "$ALVO" ] && { echo "  PASSOU  tag $TAG já existe no commit ${ALVO:0:7}"; exit 0; }
      echo "  FALHOU  tag $TAG já existe em outro commit (${ATUAL:0:7}, esperado ${ALVO:0:7}); não sobrescrevo"; exit 1
    fi
    git tag -a "$TAG" "$ALVO" -m "Release $PLAT $VER" || exit 1
    echo "  PASSOU  tag $TAG criada no commit ${ALVO:0:7} (local; push só com OK do Joaquim: git push origin $TAG)";;
  *) echo "comando desconhecido: $CMD"; exit 2;;
esac
