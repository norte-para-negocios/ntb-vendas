#!/usr/bin/env bash
# ÚNICO CAMINHO para aplicar migration na produção do Norte Vendas (ticket 06 do portão de compatibilidade).
#
#   scripts/publicar-migration.sh <NNN_nome.sql> [--ensaio]
#
# Uma migration por vez. Ordem: (1) portão de compatibilidade (04: apps em loja; 05: plano de volta e função chamando função sumida),
# (2) backup do banco, (3) resumo em português e confirmação do Joaquim NA TELA (digitar o número da migration),
# (4) aplicar, (5) recibo PASSOU com hash da migration, commit e "aplicada": true (scripts/.passou/, lido por scripts/exigir-passou.sh).
# O recibo só nasce DEPOIS de aplicar: cancelar, falhar ou reprovar não deixa recibo nenhum (o deploy do web continua recusando).
# Publicação real exige: HEAD ancestral de origin/main (faça `git fetch` antes); arquivo de versões em loja gerado de verdade
# (scripts/portao/exportar-versoes-em-loja.sh) com "geradoEm" de no máximo 24 h e fonte "app_instances" (a lista "simulada" é recusada);
# e o sha256 da migration é refeito imediatamente antes de aplicar (a migration aplicada é a cópia conferida, não o arquivo solto).
# O banco de prova do portão é o instantâneo do backup noturno DA PRODUÇÃO (e2e/contrato/banco.sh refazer), de no máximo 24 h: registro ausente, de outra
# origem ou velho = recusa antes de rodar qualquer coisa (e2e/contrato/instantaneo.mts). O nome e a data do backup vão para o resumo e para o recibo
# (backup_origem, backup_nome, backup_data), lidos do relatório do portão (o que a prova de fato usou).
# O portão roda só na cópia local; o backup vem logo antes da confirmação para ser o mais fresco possível.
# Reprovou ou não disse PASSOU: sai com 1, sem backup, sem aplicar, sem recibo. Cancelou na confirmação: sai com 3.
# Saídas: 0 aplicada | 1 reprovada/falhou | 2 recusada antes de rodar qualquer coisa | 3 cancelada por você.
#
# --ensaio: nunca toca produção. Os comandos abaixo só são aceitos COM --ensaio (para as provas usarem dublês e banco descartável):
#   PUBLICAR_PORTAO_CMD, PUBLICAR_FUNCOES_CMD, PUBLICAR_BACKUP_CMD, PUBLICAR_APLICAR_CMD (recebem MIGRATION_ARQ, MIGRATION_NUM, RELATORIO, BACKUP_ARQ no ambiente)
#   PUBLICAR_INSTANTANEO_CMD (imprime o registro JSON do banco de prova no lugar de e2e/contrato/banco.sh instantaneo)
#   PUBLICAR_MIGRATIONS_DIR, PUBLICAR_BACKUP_DIR, PASSOU_DIR, PUBLICAR_VERSOES_ARQ, PUBLICAR_MAIN_REF, PSQL
#   (PUBLICAR_MAIN_REF troca origin/main na conferência "HEAD está em origin/main"; no ensaio essa conferência só roda se ela estiver definida)
# Sem comando de backup/aplicar, o ensaio só mostra o que faria. A confirmação do ensaio vem da entrada padrão; a real, só do teclado (/dev/tty).
# Variáveis da produção (real): PORTAO_DB_URL (cópia local, 127.0.0.1), PUBLICAR_SSH_KEY, PUBLICAR_SSH_HOST (padrão do AGENTS.md; só [A-Za-z0-9_.@:-], sem começar com "-"), PUBLICAR_BACKUP_DIR.
set -uo pipefail
RAIZ="$(cd "$(dirname "$0")/.." && pwd)"; cd "$RAIZ"

ENSAIO=0; ARQUIVOS=()
for a in "$@"; do
  case "$a" in --ensaio) ENSAIO=1 ;; *) ARQUIVOS+=("$a") ;; esac
done
recusa() { echo "RECUSADO: $*"; exit 2; }

# comandos injetáveis só no ensaio
if [ "$ENSAIO" -eq 0 ]; then
  for v in PUBLICAR_PORTAO_CMD PUBLICAR_FUNCOES_CMD PUBLICAR_BACKUP_CMD PUBLICAR_APLICAR_CMD PUBLICAR_INSTANTANEO_CMD PUBLICAR_MIGRATIONS_DIR PASSOU_DIR PUBLICAR_VERSOES_ARQ PUBLICAR_MAIN_REF PSQL; do
    [ -z "${!v:-}" ] || recusa "$v só vale com --ensaio. A publicação real usa sempre os comandos oficiais deste script."
  done
fi

SSH_HOST="${PUBLICAR_SSH_HOST:-root@185.193.66.240}"; SSH_KEY="${PUBLICAR_SSH_KEY:-$HOME/.ssh/notebook_contabo_key}"
# o host vira argumento do ssh: nada que comece com "-" (opção, ex. -oProxyCommand=...), espaço ou metacaractere
[[ "$SSH_HOST" =~ ^[A-Za-z0-9_][A-Za-z0-9_.@:-]*$ ]] || recusa "PUBLICAR_SSH_HOST inválido ('$SSH_HOST'): use usuario@host ou host, sem espaço e sem começar com '-'"
[ "$ENSAIO" -eq 1 ] || unset PSQL # (já recusado acima se estivesse definido; o funcoes-sumidas.mjs também lê PSQL)

[ "${#ARQUIVOS[@]}" -eq 1 ] || recusa "informe UMA migration por vez. Uso: $0 <NNN_nome.sql> [--ensaio]"
NOME="${ARQUIVOS[0]}"
[[ "$NOME" =~ ^[0-9]{3}_[A-Za-z0-9_]+\.sql$ ]] || recusa "nome inválido '$NOME' (esperado NNN_nome.sql, sem caminho, sem curinga)"
[[ "$NOME" != *.pendente.sql ]] || recusa "'$NOME' é .pendente.sql: não é aplicada por nada"
MIGS="${PUBLICAR_MIGRATIONS_DIR:-$RAIZ/supabase/migrations}"
ARQ="$MIGS/$NOME"
[ -f "$ARQ" ] || recusa "não existe $ARQ"
NUM="${NOME%%_*}"
PASSOU_DIR="${PASSOU_DIR:-$RAIZ/scripts/.passou}"
[ "$ENSAIO" -eq 1 ] && REC_DIR="$PASSOU_DIR/ensaio" || REC_DIR="$PASSOU_DIR"
HASH="$(shasum -a 256 "$ARQ" | cut -d' ' -f1)"
COMMIT="$(git rev-parse HEAD 2>/dev/null || echo desconhecido)"

if [ "$ENSAIO" -eq 0 ]; then
  [ "$COMMIT" != desconhecido ] || recusa "fora de um repositório git"
  [ -z "$(git status --porcelain -- "$ARQ")" ] || recusa "a migration tem mudança não commitada: o recibo precisa de um commit (faça commit e rode de novo)"
  [ -n "${PORTAO_DB_URL:-}" ] || recusa "defina PORTAO_DB_URL com a cópia local do banco (postgresql://...@127.0.0.1:porta/banco), nunca a produção"
fi

# HEAD precisa estar em origin/main: só se publica o que já foi revisado e integrado (em produção, sempre; no ensaio, só com PUBLICAR_MAIN_REF)
if [ "$ENSAIO" -eq 0 ] || [ -n "${PUBLICAR_MAIN_REF:-}" ]; then
  MAIN_REF="${PUBLICAR_MAIN_REF:-origin/main}"
  git rev-parse -q --verify "$MAIN_REF^{commit}" >/dev/null 2>&1 || recusa "não achei $MAIN_REF (rode git fetch origin main)"
  git merge-base --is-ancestor "$COMMIT" "$MAIN_REF" 2>/dev/null || recusa "o HEAD (${COMMIT:0:10}) não está em origin/main. Integre e envie a migration para a main (git fetch origin main antes) e publique a partir dela."
fi

# lista de versões em loja: gerada de verdade (scripts/portao/exportar-versoes-em-loja.sh), recente, nunca simulada
VERSOES_ARQ="${PUBLICAR_VERSOES_ARQ:-$RAIZ/contratos/versoes-em-loja.json}"
node scripts/portao/conferir-versoes.mjs "$VERSOES_ARQ" 2>&1 || recusa "lista de versões em loja não vale (veja acima). Gere com scripts/portao/exportar-versoes-em-loja.sh."

# banco de prova: backup noturno da produção, no máximo 24 h. Sem registro, de outra origem ou velho: recusa antes de rodar qualquer coisa.
if [ "$ENSAIO" -eq 1 ] && [ -n "${PUBLICAR_INSTANTANEO_CMD:-}" ]; then INST_JSON="$(bash -c "$PUBLICAR_INSTANTANEO_CMD" 2>/dev/null)" || INST_JSON=""
else INST_JSON="$(e2e/contrato/banco.sh instantaneo 2>/dev/null)" || INST_JSON=""; fi
printf '%s' "$INST_JSON" | npx tsx e2e/contrato/instantaneo.mts --stdin 2>&1 || recusa "o banco de prova do portão não vale (veja acima). Refaça com e2e/contrato/banco.sh refazer (backup noturno da produção) e rode de novo."
campo_json() { node -e 'let j={};try{j=JSON.parse(process.argv[1])}catch{};process.stdout.write(String(j[process.argv[2]]??""))' "$1" "$2"; }

LOCK="${TMPDIR:-/tmp}/ntb-publicar-migration.lock"
mkdir "$LOCK" 2>/dev/null || recusa "outra publicação está rodando ($LOCK). Se tiver certeza que não, apague a pasta."
trap 'rmdir "$LOCK" 2>/dev/null' EXIT

SAIDA="$(mktemp -d)"; RELATORIO="$SAIDA/portao.json"
export MIGRATION_ARQ="$ARQ" MIGRATION_NUM="$NUM" RELATORIO

# ---------------------------------------------------------------- comandos oficiais (produção)
cmd_portao_real() { scripts/portao/portao-migration.sh "$ARQ" --volta --versoes="$VERSOES_ARQ" --relatorio="$RELATORIO"; }
cmd_funcoes_real() {
  node scripts/portao/funcoes-sumidas.mjs volta --db "$PORTAO_DB_URL" --numero "$((10#$NUM))" || return 1
  # função chamando função sumida: reprova só o que a migration cria de NOVO (defeitos que já existiam na cópia antes dela ficam como aviso)
  local volta="$RAIZ/supabase/rollbacks/${NUM}_voltar.sql" args=()
  [ -f "$volta" ] && args=(--volta "$volta")
  node scripts/portao/funcoes-sumidas.mjs novas --db "$PORTAO_DB_URL" --migration "$ARQ" "${args[@]}"
}
cmd_backup_real() { ssh -i "$SSH_KEY" "$SSH_HOST" "docker exec supabase-db pg_dump -U supabase_admin -d ntb_vendas -Fc" > "$BACKUP_ARQ"; }
cmd_aplicar_real() {
  ssh -i "$SSH_KEY" "$SSH_HOST" "docker exec -i supabase-db psql -U supabase_admin -d ntb_vendas -v ON_ERROR_STOP=1" < "$APLICAR_ARQ" \
    && ssh -i "$SSH_KEY" "$SSH_HOST" "docker exec supabase-db psql -U supabase_admin -d ntb_vendas -c \"NOTIFY pgrst, 'reload schema';\""
}

rodar_gate() { # rodar_gate "nome" "comando injetado" funcao_real  -> saída em $SAIDA/nome.log; 0 só com exit 0 E a palavra PASSOU
  local nome="$1" injetado="$2" real="$3" log="$SAIDA/$1.log" rc
  if [ "$ENSAIO" -eq 1 ] && [ -n "$injetado" ]; then bash -c "$injetado" >"$log" 2>&1; rc=$?
  else "$real" >"$log" 2>&1; rc=$?; fi
  tail -n 6 "$log" | sed 's/^/    /'
  [ "$rc" -eq 0 ] && grep -q 'PASSOU' "$log" && ! grep -q 'REPROVOU' "$log"
}
reprovou() { echo; echo "REPROVOU no portão ($1). NADA foi aplicado, nenhum backup feito, nenhum recibo gravado. Conserte a migration ou o app e rode de novo."; exit 1; }

echo "== Publicar migration $NOME ($([ "$ENSAIO" -eq 1 ] && echo ENSAIO || echo PRODUÇÃO))"
echo "   hash ${HASH:0:16}  commit ${COMMIT:0:10}"
echo "-- 1. Portão de compatibilidade (apps em loja)"
rodar_gate portao "${PUBLICAR_PORTAO_CMD:-}" cmd_portao_real || reprovou "compatibilidade com os apps em loja"
echo "-- 2. Plano de volta e funções que chamam funções"
rodar_gate funcoes "${PUBLICAR_FUNCOES_CMD:-}" cmd_funcoes_real || reprovou "plano de volta ou função chamando função sumida"

# o que a prova de fato usou (o portão grava o registro no relatório); sem relatório (ensaio com dublê), vale o registro conferido no começo
if [ ! -s "$RELATORIO" ] && [ "$ENSAIO" -eq 0 ]; then
  reprovou "o portão não deixou relatório ($RELATORIO): sem ele não há como provar a base comparada nem o backup usado"
fi
if [ -s "$RELATORIO" ]; then
  R_INST="$(node -e 'try{const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));if(j.instantaneo)process.stdout.write(JSON.stringify(j.instantaneo))}catch{}' "$RELATORIO")"
  [ -z "$R_INST" ] || INST_JSON="$R_INST"
  # o portão compara com a base (mesmo instantâneo, sem a migration): relatório de portão sem isso é de versão antiga e não vale como prova
  B_BASE="$(node -e 'try{const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));process.stdout.write(j.base_comparada===true?"true":"false")}catch{process.stdout.write("false")}' "$RELATORIO")"
  B_JA="$(node -e 'try{const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));process.stdout.write(String(Number(j.ja_existentes_total)||0))}catch{process.stdout.write("0")}' "$RELATORIO")"
  [ "$B_BASE" = "true" ] || reprovou "o relatório do portão não diz que comparou com a base (base_comparada). Rode o portão atual"
fi
B_BASE="${B_BASE:-false}"; B_JA="${B_JA:-0}"
B_ORIGEM="$(campo_json "$INST_JSON" origem)"; B_NOME="$(campo_json "$INST_JSON" backup_nome)"; B_DATA="$(campo_json "$INST_JSON" backup_data)"

# O recibo definitivo só é gravado DEPOIS de aplicar (escreve_recibo, no fim). Nada é gravado antes: portão passou + cancelou = sem recibo.
REC="$REC_DIR/migration-$NOME-${HASH:0:12}.passou.json"
escreve_recibo() { # recibo atômico: grava num temporário e move
  mkdir -p "$REC_DIR"
  printf '{\n "tipo": "migration",\n "arquivo": "%s",\n "numero": "%s",\n "sha256": "%s",\n "commit": "%s",\n "passou": true,\n "aplicada": true,\n "ensaio": %s,\n "backup_origem": "%s",\n "backup_nome": "%s",\n "backup_data": "%s",\n "base_comparada": %s,\n "ja_existentes": %s,\n "quando": "%s"\n}\n' \
    "$NOME" "$NUM" "$HASH" "$COMMIT" "$([ "$ENSAIO" -eq 1 ] && echo true || echo false)" "$B_ORIGEM" "$B_NOME" "$B_DATA" "$B_BASE" "$B_JA" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$REC.tmp" && mv "$REC.tmp" "$REC"
}

echo "-- 3. Backup do banco"
BDIR="${PUBLICAR_BACKUP_DIR:-$HOME/backups-norte-vendas}"; mkdir -p "$BDIR"
export BACKUP_ARQ="$BDIR/ntb_vendas-antes-da-$NUM-$(date +%Y%m%d-%H%M%S).dump"
if [ "$ENSAIO" -eq 1 ] && [ -z "${PUBLICAR_BACKUP_CMD:-}" ]; then echo "   (ENSAIO: backup não executado)"
else
  if [ "$ENSAIO" -eq 1 ]; then bash -c "$PUBLICAR_BACKUP_CMD"; else cmd_backup_real; fi || { rm -f "$BACKUP_ARQ"; echo "Backup FALHOU. NADA foi aplicado."; exit 1; }
  [ -s "$BACKUP_ARQ" ] || { echo "Backup vazio. NADA foi aplicado."; exit 1; }
  echo "   backup: $BACKUP_ARQ ($(wc -c < "$BACKUP_ARQ" | tr -d ' ') bytes)"
fi

echo
echo "================================ RESUMO ================================"
echo " Migration : $NOME"
echo " Destino   : $([ "$ENSAIO" -eq 1 ] && echo 'ENSAIO (nada em produção)' || echo 'PRODUÇÃO (Contabo, banco ntb_vendas)')"
echo " Portão    : PASSOU (apps em loja)   Funções/volta: PASSOU"
echo " Prova     : contra o backup da $B_ORIGEM $B_NOME (feito em $B_DATA)"
echo " Backup    : $BACKUP_ARQ"
echo " Lembrete  : lojas fechadas? app novo já publicado e conferido em todas as lojas? ERP só de madrugada."
echo "========================================================================="
printf "Digite o número da migration (%s) para aplicar, ou ENTER para cancelar: " "$NUM"
if [ "$ENSAIO" -eq 1 ]; then read -r RESP || RESP=""
else
  [ -r /dev/tty ] || { echo; echo "Sem terminal para confirmar. NADA foi aplicado."; exit 3; }
  read -r RESP < /dev/tty || RESP=""
fi
[ "$RESP" = "$NUM" ] || { echo; echo "Cancelado (digitado: '${RESP}'). NADA foi aplicado."; exit 3; }

# sha256 refeito IMEDIATAMENTE antes de aplicar: copia o arquivo, confere a cópia contra o hash do portão e aplica a cópia (sem brecha entre conferir e usar)
APLICAR_ARQ="$SAIDA/aplicar-$NOME"
cp "$ARQ" "$APLICAR_ARQ" || { echo "Não consegui copiar a migration. NADA foi aplicado."; exit 1; }
[ "$(shasum -a 256 "$APLICAR_ARQ" | cut -d' ' -f1)" = "$HASH" ] || { echo "A migration mudou depois do portão (sha256 diferente). NADA foi aplicado, nenhum recibo gravado. Rode de novo desde o começo."; exit 1; }
if [ "$ENSAIO" -eq 0 ]; then
  [ "$(git rev-parse HEAD 2>/dev/null)" = "$COMMIT" ] || { echo "O commit mudou durante a publicação. NADA foi aplicado."; exit 1; }
fi
export MIGRATION_ARQ="$APLICAR_ARQ"

echo "-- 4. Aplicando"
if [ "$ENSAIO" -eq 1 ] && [ -z "${PUBLICAR_APLICAR_CMD:-}" ]; then echo "   (ENSAIO: aplicar não executado)"
else
  if [ "$ENSAIO" -eq 1 ]; then bash -c "$PUBLICAR_APLICAR_CMD"; else cmd_aplicar_real; fi || { echo "APLICAR FALHOU. Veja o banco; o backup está em $BACKUP_ARQ e o plano de volta em supabase/rollbacks/${NUM}_voltar.sql."; exit 1; }
fi
escreve_recibo || { echo "APLICADA, mas o recibo não foi gravado. Sem o recibo o deploy do web é recusado (scripts/exigir-passou.sh). Grave o recibo antes de seguir."; exit 1; }
echo "MIGRATION $NOME APLICADA. Recibo: $REC"
exit 0
