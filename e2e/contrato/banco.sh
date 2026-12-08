#!/usr/bin/env bash
# Banco de hoje (cópia local) para o contrato: prepara e restaura a base do gravador/repetidor. SÓ 127.0.0.1, cópia local. Nunca toca a produção.
# Uso: e2e/contrato/banco.sh <preparar|restaurar|status>
#   preparar  = aplica na cópia o "PLANO DE VOLTA ATRÁS" da 198 (é o estado da produção hoje: a 198 foi desfeita em 01/12) e tira o instantâneo
#               `ntb_vendas_contrato_base`. Só roda uma vez; se o instantâneo já existe, recusa (use `restaurar`).
#   aplicar <arquivo.sql> = aplica o SQL no banco `ntb_vendas` da cópia e reinicia API/Realtime (recarrega o cache de funções). Usado pelo portão de migration.
#   consultar = lê um SQL do stdin, roda no `ntb_vendas` e imprime o resultado seco (psql -tA). Só leitura por convenção.
#   restaurar = volta o banco `ntb_vendas` ao instantâneo (derruba e recria a partir dele; reinicia API e Realtime da cópia) e congela o
#               preço por horário no RELÓGIO FIXO do contrato (e2e/contrato/relogio-fixo.sql; NTB_RELOGIO_CONTRATO troca o instante de
#               referência, padrão '2026-12-07 12:00', segunda no almoço). Sem isso o contrato passa ou reprova conforme a hora do dia.
set -euo pipefail
RAIZ="$(cd "$(dirname "$0")/../.." && pwd)"
DADOS="$RAIZ/.local-data"
[ -f "$DADOS/env" ] || { echo "RECUSADO: sem .local-data/env (cópia local não configurada)"; exit 2; }
set -a; . "$DADOS/env"; set +a
# Pilha própria (e2e/contrato/pilha.sh): NTB_PILHA troca o prefixo dos contêineres e NTB_PORTA_PG/NTB_PORTA_API as portas. Sem elas, a cópia de sempre.
PILHA="${NTB_PILHA:-ntb-vendas-local}"; PORTA_PG="${NTB_PORTA_PG:-54430}"; PORTA_API="${NTB_PORTA_API:-54431}"
DB=$PILHA-db; BANCO=ntb_vendas; BASE=ntb_vendas_contrato_base
docker info >/dev/null 2>&1 || { echo "Docker parado: rode 'colima start --cpu 4 --memory 8 --disk 60'."; exit 2; }
# Trava: o contêiner tem de ser o da cópia local, com a porta presa em 127.0.0.1.
docker port "$DB" 5432/tcp 2>/dev/null | grep -q "^127.0.0.1:$PORTA_PG\$" || { echo "RECUSADO: $DB não está em 127.0.0.1:$PORTA_PG"; exit 2; }
psql_() { docker exec -i -e PGOPTIONS="-c client_min_messages=warning" -e PGPASSWORD="$POSTGRES_PASSWORD" "$DB" psql -h 127.0.0.1 -U supabase_admin -v ON_ERROR_STOP=1 -q "$@"; }
parar_api() { docker stop $PILHA-rest $PILHA-realtime >/dev/null; }
subir_api() {
  docker start $PILHA-rest $PILHA-realtime >/dev/null
  for _ in $(seq 1 60); do
    curl -s -o /dev/null -w '%{http_code}' --max-time 2 "http://127.0.0.1:$PORTA_API/rest/v1/" 2>/dev/null | grep -qE '^(200|401)$' && return 0; sleep 1
  done
  echo "API local não voltou em 60 s"; exit 1
}
existe() { [ "$(psql_ -d postgres -tAc "select 1 from pg_database where datname='$1'")" = 1 ]; }

case "${1:-}" in
  preparar)
    existe "$BASE" && { echo "RECUSADO: o instantâneo $BASE já existe (use 'restaurar')."; exit 2; }
    MIG="$(ls "$RAIZ"/supabase/migrations/198_*.sql)"
    TMP="$(mktemp)"; trap 'rm -f "$TMP"' EXIT
    # O plano de volta está comentado no fim da 198, depois da linha "PLANO DE VOLTA ATRÁS": tira o primeiro "-- " de cada linha.
    awk '/PLANO DE VOLTA ATR/{f=1; next} f && /^-- /{sub(/^-- /,""); print} f && /^--$/{next}' "$MIG" | grep -v '^$' > "$TMP"
    grep -q '^begin;' "$TMP" && grep -q '^commit;' "$TMP" || { echo "plano de volta da 198 não encontrado em $MIG"; exit 1; }
    if psql_ -d "$BANCO" -tAc "select 1 from pg_proc where proname='_close_cash_shift_secure_base'" | grep -q 1; then
      echo "Aplicando o plano de volta da 198 na cópia (a produção está assim desde 01/12)..."
      psql_ -d "$BANCO" < "$TMP"
    else echo "A cópia já está sem a 198."; fi
    parar_api
    psql_ -d postgres -c "select pg_terminate_backend(pid) from pg_stat_activity where datname='$BANCO' and pid <> pg_backend_pid()" >/dev/null
    psql_ -d postgres -c "create database $BASE template $BANCO owner supabase_admin"
    subir_api
    echo "Instantâneo $BASE criado."
    ;;
  restaurar)
    existe "$BASE" || { echo "sem instantâneo: rode 'preparar'"; exit 2; }
    parar_api
    psql_ -d postgres -c "select pg_terminate_backend(pid) from pg_stat_activity where datname in ('$BANCO') and pid <> pg_backend_pid()" >/dev/null
    psql_ -d postgres -c "drop database if exists $BANCO with (force)"
    psql_ -d postgres -c "create database $BANCO template $BASE owner supabase_admin"
    psql_ -d "$BANCO" -v relogio="${NTB_RELOGIO_CONTRATO:-2026-12-07 12:00}" < "$(dirname "$0")/relogio-fixo.sql"
    subir_api
    echo "Banco restaurado do instantâneo (preço por horário no relógio fixo ${NTB_RELOGIO_CONTRATO:-2026-12-07 12:00})."
    ;;
  aplicar)
    [ -f "${2:-}" ] || { echo "Uso: $0 aplicar <arquivo.sql>"; exit 2; }
    psql_ -d "$BANCO" < "$2"
    parar_api; subir_api
    ;;
  consultar)
    psql_ -d "$BANCO" -tA
    ;;
  status)
    existe "$BASE" && echo "instantâneo: sim" || echo "instantâneo: não"
    psql_ -d "$BANCO" -tAc "select 'sem a 198: '||((select count(*) from pg_proc where proname='_close_cash_shift_secure_base')=0)"
    ;;
  *) echo "Uso: $0 <preparar|restaurar|aplicar|consultar|status>"; exit 2 ;;
esac
