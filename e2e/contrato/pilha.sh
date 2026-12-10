#!/usr/bin/env bash
# Pilha própria do contrato (ver pilha.yml): sobe um Postgres/API/Realtime separados e copia para ele o instantâneo `ntb_vendas_contrato_base` da cópia
# local (a "do banco de hoje"), criando lá o próprio instantâneo. Depois use as variáveis que o `criar` imprime com banco.sh, gravar.sh, repetir.mts.
# Uso: e2e/contrato/pilha.sh <criar|parar|apagar|status>   (NTB_PILHA, NTB_PORTA_PG, NTB_PORTA_API: padrão ntb-a03, 54440, 54441)
# SÓ 127.0.0.1, SÓ cópia local. Nunca toca a produção.
set -euo pipefail
RAIZ="$(cd "$(dirname "$0")/../.." && pwd)"
[ -f "$RAIZ/.local-data/env" ] || { echo "RECUSADO: sem .local-data/env"; exit 2; }
set -a; . "$RAIZ/.local-data/env"; set +a
export PILHA="${NTB_PILHA:-ntb-a03}" NTB_PORTA_PG="${NTB_PORTA_PG:-54440}" NTB_PORTA_API="${NTB_PORTA_API:-54441}"
ORIGEM_DB=ntb-vendas-local-db
DC=(docker compose -f "$RAIZ/e2e/contrato/pilha.yml")
psql_() { docker exec -i -e PGOPTIONS="-c client_min_messages=warning" -e PGPASSWORD="$POSTGRES_PASSWORD" "$PILHA-db" psql -h 127.0.0.1 -U supabase_admin -v ON_ERROR_STOP=1 -q "$@"; }
case "${1:-}" in
  criar)
    docker info >/dev/null 2>&1 || { echo "Docker parado"; exit 2; }
    "${DC[@]}" up -d db
    until docker exec "$PILHA-db" pg_isready -U postgres -h 127.0.0.1 >/dev/null 2>&1; do sleep 2; done
    # pilha antiga com instantâneo de OUTRO backup: apaga e recopia (senão o portão da pilha provaria contra dado velho)
    META_ORIGEM="$(docker exec -e PGPASSWORD="$POSTGRES_PASSWORD" "$ORIGEM_DB" psql -h 127.0.0.1 -U supabase_admin -d postgres -tAc "select coalesce(shobj_description(oid,'pg_database'),'') from pg_database where datname='ntb_vendas_contrato_base'")"
    META_PILHA="$(psql_ -d postgres -tAc "select coalesce(shobj_description(oid,'pg_database'),'') from pg_database where datname='ntb_vendas_contrato_base'")"
    if [ -n "$META_ORIGEM" ] && [ "$META_ORIGEM" != "$META_PILHA" ]; then
      echo "Instantâneo da pilha difere do da cópia compartilhada: recopiando."
      docker stop "$PILHA-rest" "$PILHA-realtime" >/dev/null 2>&1 || true
      psql_ -d postgres -c "drop database if exists ntb_vendas_contrato_base with (force)"
      psql_ -d postgres -c "drop database if exists ntb_vendas with (force)"
    fi
    if [ "$(psql_ -d postgres -tAc "select 1 from pg_database where datname='ntb_vendas'")" != 1 ]; then
      # só lê da cópia compartilhada (um pg_dump do instantâneo); não derruba nem altera nada nela
      docker exec -e PGPASSWORD="$POSTGRES_PASSWORD" "$ORIGEM_DB" psql -h 127.0.0.1 -U supabase_admin -d postgres -tAc "select 1 from pg_database where datname='ntb_vendas_contrato_base'" | grep -q 1 || { echo "RECUSADO: a cópia compartilhada não tem o instantâneo ntb_vendas_contrato_base (rode banco.sh refazer)"; exit 2; }
      # papéis que a cópia compartilhada tem e a imagem nova ainda não (ex.: supabase_realtime_admin); os que já existem dão "already exists" e seguem
      docker exec -e PGPASSWORD="$POSTGRES_PASSWORD" "$ORIGEM_DB" pg_dumpall -h 127.0.0.1 -U supabase_admin --roles-only --no-role-passwords | docker exec -i -e PGPASSWORD="$POSTGRES_PASSWORD" "$PILHA-db" psql -h 127.0.0.1 -U supabase_admin -d postgres -q -o /dev/null 2>/dev/null || true
      psql_ -d postgres -c "drop database if exists ntb_vendas with (force)"
      psql_ -d postgres -c "create database ntb_vendas owner supabase_admin"
      docker exec -e PGPASSWORD="$POSTGRES_PASSWORD" "$ORIGEM_DB" pg_dump -h 127.0.0.1 -U supabase_admin -d ntb_vendas_contrato_base --no-comments | psql_ -d ntb_vendas -o /dev/null
    fi
    psql_ -d postgres -c "alter role authenticator with password '$POSTGRES_PASSWORD'"
    "${DC[@]}" up -d
    NTB_PILHA="$PILHA" NTB_PORTA_PG="$NTB_PORTA_PG" NTB_PORTA_API="$NTB_PORTA_API" "$RAIZ/e2e/contrato/banco.sh" status >/dev/null 2>&1 || true
    if [ "$(psql_ -d postgres -tAc "select 1 from pg_database where datname='ntb_vendas_contrato_base'")" != 1 ]; then
      docker stop "$PILHA-rest" "$PILHA-realtime" >/dev/null 2>&1 || true
      psql_ -d postgres -c "select pg_terminate_backend(pid) from pg_stat_activity where datname='ntb_vendas' and pid <> pg_backend_pid()" >/dev/null
      psql_ -d postgres -c "create database ntb_vendas_contrato_base template ntb_vendas owner supabase_admin"
      "${DC[@]}" up -d
    fi
    # o pg_dump acima vai sem comentários: leva o registro de origem do instantâneo (backup da produção, data) da cópia compartilhada para o da pilha,
    # senão o portão da pilha recusa "banco de prova sem registro de origem"
    META="$(docker exec -e PGPASSWORD="$POSTGRES_PASSWORD" "$ORIGEM_DB" psql -h 127.0.0.1 -U supabase_admin -d postgres -tAc "select coalesce(shobj_description(oid,'pg_database'),'') from pg_database where datname='ntb_vendas_contrato_base'")"
    case "$META" in *\'*) echo "RECUSADO: registro de origem com aspas simples"; exit 2 ;; esac
    [ -z "$META" ] || psql_ -d postgres -c "comment on database ntb_vendas_contrato_base is '$META'"
    echo "Pilha $PILHA pronta. Use: export NTB_PILHA=$PILHA NTB_PORTA_PG=$NTB_PORTA_PG NTB_PORTA_API=$NTB_PORTA_API  (e .env.local com NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:$NTB_PORTA_API)"
    ;;
  parar) "${DC[@]}" stop ;;
  apagar) "${DC[@]}" down -v ;;
  status) docker ps --format '{{.Names}} {{.Status}} {{.Ports}}' | grep "^$PILHA-" || echo "pilha parada" ;;
  *) echo "Uso: $0 <criar|parar|apagar|status>"; exit 2 ;;
esac
