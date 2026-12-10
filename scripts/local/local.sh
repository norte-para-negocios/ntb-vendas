#!/usr/bin/env bash
# Cópia local do Norte Vendas. Uso: scripts/local/local.sh <subir|baixar|restaurar|resetar|usuarios|dev|conferir|foto|doctor|parar|status>
# Portas: Postgres 54430, API (PostgREST + Realtime) 54431, Vendas (next dev) 3108. A cópia do ERP usa 54420-54422 e 3107.
# NUNCA fala com a produção, exceto `baixar`, que só lista (ls) e copia (scp) o backup noturno já pronto no servidor.
set -euo pipefail
RAIZ="$(cd "$(dirname "$0")/../.." && pwd)"
DADOS="$RAIZ/.local-data"
[ -f "$DADOS/env" ] && { set -a; . "$DADOS/env"; set +a; }
DC=(docker compose -f "$RAIZ/scripts/local/docker-compose.yml" --env-file "$DADOS/env")
SERVIDOR="root@185.193.66.240"
CHAVE="$HOME/.ssh/notebook_contabo_key"
DB=ntb-vendas-local-db
BANCO=ntb_vendas

docker_ok() { docker info >/dev/null 2>&1 || { echo "Docker parado: rode 'colima start --cpu 4 --memory 8 --disk 60'."; exit 1; }; }
esperar_db() { for _ in $(seq 1 90); do docker exec $DB pg_isready -U postgres -h 127.0.0.1 >/dev/null 2>&1 && return 0; sleep 2; done; echo "Postgres não subiu"; exit 1; }
# psql como supabase_admin (dono do banco, como na produção). $1 = SQL, $2 = banco (padrão: o da cópia).
sql() { docker exec -i -e PGOPTIONS="-c client_min_messages=warning" -e PGPASSWORD="${POSTGRES_PASSWORD:-}" $DB psql -h 127.0.0.1 -U supabase_admin -d "${2:-$BANCO}" -v ON_ERROR_STOP=1 -q -c "$1"; }
sql_arq() { docker exec -i -e PGOPTIONS="-c client_min_messages=warning" -e PGPASSWORD="${POSTGRES_PASSWORD:-}" $DB psql -h 127.0.0.1 -U supabase_admin -d "$BANCO" -v ON_ERROR_STOP=1 -q; }
# Recusa se a limpeza de segredos não terminou (a marca ntb_local.copia_limpa é gravada na mesma transação do limpar-segredos.sql).
exigir_copia_limpa() {
  docker_ok
  docker exec -e PGPASSWORD="${POSTGRES_PASSWORD:-}" $DB psql -h 127.0.0.1 -U supabase_admin -d "$BANCO" -tAc "select 1 from ntb_local.copia_limpa where id = 1" 2>/dev/null | grep -q 1 \
    || { echo "RECUSADO: a cópia local não tem a marca de 'cópia limpa' (a limpeza de segredos não terminou ou nunca rodou). Rode 'scripts/local/local.sh resetar'."; return 1; }
}
ultimo_dump() { ls -t "$DADOS"/dump/vendas-2*.dump 2>/dev/null | head -1 || true; }

cmd="${1:-}"
case "$cmd" in
  subir)
    docker_ok; node "$RAIZ/scripts/local/gerar-env.mjs"
    if docker exec -e PGPASSWORD="${POSTGRES_PASSWORD:-}" $DB psql -h 127.0.0.1 -U supabase_admin -d "$BANCO" -tAc "select 1 from public.stores limit 1" 2>/dev/null | grep -q 1; then
      # Banco com dados mas sem a marca de limpeza = pode ter segredo da produção: não sobe API nem Realtime.
      exigir_copia_limpa || { "${DC[@]}" stop realtime rest proxy >/dev/null 2>&1 || true; exit 1; }
      "${DC[@]}" up -d
      echo "Banco, API (127.0.0.1:54431) e Realtime no ar. Agora: scripts/local/local.sh dev   (Vendas em http://127.0.0.1:3108)"
    else
      "${DC[@]}" up -d db; esperar_db
      echo "Banco vazio: rode 'scripts/local/local.sh baixar' (se não houver dump) e depois 'restaurar'."
    fi
    ;;
  baixar)
    # SOMENTE LEITURA no servidor: ls + scp do último backup noturno do ntb_vendas (vendas-AAAA-MM-DD.dump).
    # NÃO é o vendas-frio-*.dump (outro banco). Nenhum outro comando remoto.
    mkdir -p "$DADOS/dump"
    ULTIMO="$(ssh -i "$CHAVE" -o BatchMode=yes "$SERVIDOR" 'ls -t /root/backups-diarios/vendas-2*.dump | head -1')"
    [ -n "$ULTIMO" ] || { echo "Sem backup vendas-2*.dump no servidor. PARE e pergunte ao Joaquim: nenhum pg_dump novo sem OK."; exit 1; }
    echo "Copiando $ULTIMO (dump de $(basename "$ULTIMO" | grep -oE '[0-9]{4}-[0-9]{2}-[0-9]{2}'): o ERP e o Vendas têm de ser da MESMA noite para o robô de perdidas)"
    scp -i "$CHAVE" -o BatchMode=yes "$SERVIDOR:$ULTIMO" "$DADOS/dump/"
    ARQ="$DADOS/dump/$(basename "$ULTIMO")"
    # Confere que é mesmo o ntb_vendas (e não outro banco) olhando só o índice do dump.
    if command -v pg_restore >/dev/null; then IDX="$(pg_restore -l "$ARQ")"; else docker_ok; IDX="$(docker exec -i $DB pg_restore -l < "$ARQ")"; fi
    # here-string e não `echo | grep -q`: com `set -o pipefail`, o grep -q fecha o cano no primeiro acerto, o echo leva SIGPIPE (141) e a conferência
    # reprovava um dump bom quando o índice era grande (visto em 09/12/2026 com o dump de 17 MB, 1302 entradas).
    if grep -q 'dbname: ntb_vendas$' <<<"$IDX" && grep -q ' TABLE public stores ' <<<"$IDX" && grep -q ' TABLE public store_users ' <<<"$IDX"; then
      echo "Dump conferido: banco ntb_vendas (stores, store_users)."
    else
      rm -f "$ARQ"; echo "O arquivo baixado NÃO é o ntb_vendas. Apaguei e parei. Avise o Joaquim; não tente outro comando no servidor."; exit 1
    fi
    ;;
  restaurar)
    docker_ok; node "$RAIZ/scripts/local/gerar-env.mjs"
    DUMP="$(ultimo_dump)"
    [ -n "$DUMP" ] || { echo "Sem dump em .local-data/dump (rode 'baixar')."; exit 1; }
    "${DC[@]}" up -d db; esperar_db
    "${DC[@]}" stop realtime rest proxy >/dev/null 2>&1 || true
    echo "Restaurando $DUMP ..."
    sql "alter role authenticator with password '$POSTGRES_PASSWORD';" postgres
    sql "do \$\$ begin if not exists (select 1 from pg_roles where rolname='supabase_realtime_admin') then create role supabase_realtime_admin noinherit createrole login; end if; if not exists (select 1 from pg_roles where rolname='norte_admin_svc') then create role norte_admin_svc nologin; end if; end \$\$;" postgres
    sql "drop database if exists $BANCO with (force);" postgres
    sql "create database $BANCO template template0 owner supabase_admin;" postgres
    # Fora da cópia: schemas do Realtime da produção (o Realtime local cria os dele), cópias antigas bkp_* e o schema do MCP (norte_admin).
    docker exec -i -e PGPASSWORD="$POSTGRES_PASSWORD" $DB pg_restore -h 127.0.0.1 -U supabase_admin -d "$BANCO" --exclude-schema=realtime --exclude-schema=_realtime --exclude-schema='bkp_*' --exclude-schema=norte_admin < "$DUMP" > "$DADOS/restaura.log" 2>&1 || true
    echo "Erros do restore: $(grep -c -i 'error' "$DADOS/restaura.log" || true) (ver .local-data/restaura.log)"
    sql "create schema if not exists _realtime authorization supabase_admin;"
    echo "Limpando segredos..."
    sql_arq < "$RAIZ/scripts/local/limpar-segredos.sql"
    echo "Criando logins de teste..."
    node "$RAIZ/scripts/local/gerar-usuarios.mjs" | sql_arq
    echo "Semeando cenários de teste (KDS no Sertão/ODARA; mesas, caixa e casos extremos na ZZ)..."
    sql_arq < "$RAIZ/scripts/local/semear-cenarios.sql"
    "${DC[@]}" up -d
    echo "Pronto. Logins de teste: scripts/local/local.sh usuarios"
    ;;
  resetar)
    # Volta ao estado inicial: refaz o restore a partir do dump já baixado (sem nova ida ao servidor).
    exec "$0" restaurar
    ;;
  usuarios)
    # Lista os logins SEM a senha (nunca imprimir senha no terminal). As senhas ficam só em .local-data/logins.txt.
    echo "Senhas em: $DADOS/logins.txt (abra o arquivo)"; awk '!/^#/ && NF { print $1, $3, $4, $5 }' "$DADOS/logins.txt"
    ;;
  foto)
    # Contagem das tabelas principais + soma de valores, para comparar antes/depois do reset.
    sql "select 'stores' t, count(*)::text c from stores union all select 'store_users', count(*)::text from store_users union all select 'orders', count(*)::text from orders union all select 'orders_total', coalesce(sum(total),0)::text from orders union all select 'order_items', count(*)::text from order_items union all select 'products', count(*)::text from products union all select 'tables', count(*)::text from tables union all select 'cash_shifts', count(*)::text from cash_shifts union all select 'fiscal_notas', count(*)::text from fiscal_notas union all select 'segredos', (select count(*) from store_omie_secrets)+(select count(*) from store_ntb_estoque_secrets)+(select count(*) from store_fiscal_certificate_secrets)+(select count(*) from store_fiscal_config_secrets)||'' order by 1;"
    ;;
  dev)
    exigir_copia_limpa || exit 1
    cd "$RAIZ"; [ -d node_modules ] || npm ci
    # Trava: sem .env.local apontando para 127.0.0.1 o Vendas cairia no fallback fixo = banco de PRODUÇÃO.
    [ -f .env.local ] && grep -q '^NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54431$' .env.local \
      || { echo "RECUSADO: .env.local ausente ou fora do padrão. Rode 'scripts/local/local.sh subir' (gera o .env.local local). Sem ele o app falaria com a PRODUÇÃO."; exit 1; }
    # Trava do ticket 14: o dev também recusa subir sem as duas travas (SEFAZ e Omie) ligadas no .env.local.
    grep -q '^NTB_FISCAL_BLOQUEADO=1$' .env.local && grep -q '^NTB_OMIE_BLOQUEADO=1$' .env.local \
      || { echo "RECUSADO: .env.local sem NTB_FISCAL_BLOQUEADO=1 e NTB_OMIE_BLOQUEADO=1. Rode 'scripts/local/local.sh subir' (regera o .env.local). Sem elas a cópia poderia emitir nota real ou escrever no Omie."; exit 1; }
    # O .env.local manda sobre qualquer variável que já esteja no seu terminal (o Next não sobrescreve o ambiente).
    set -a; . ./.env.local; set +a
    # Variável exportada no terminal não pode desligar a trava: forçadas depois do .env.local.
    export NTB_FISCAL_BLOQUEADO=1 NTB_OMIE_BLOQUEADO=1 NEXT_TELEMETRY_DISABLED=1
    # O log do servidor também vai para .local-data/dev.log (o agente lê o log sem pedir ao Joaquim).
    mkdir -p "$DADOS"; npx next dev -p 3108 -H 127.0.0.1 2>&1 | tee -a "$DADOS/dev.log"
    ;;
  conferir)
    exec node "$RAIZ/scripts/local/conferir-isolamento.mjs" "${2:-http://127.0.0.1:3108}"
    ;;
  doctor)
    # Confere o ambiente ANTES de uma rodada longa (robô de caixa leva ~60 min): disco, Docker e contêineres.
    ok=1
    LIVRE_GB=$(df -g "$HOME" | awk 'NR==2 {print $4}')
    if [ "${LIVRE_GB:-0}" -lt 5 ]; then echo "FALHA: só ${LIVRE_GB} GB livres em $HOME (mínimo 5 GB; o Colima corrompe com disco cheio)."; ok=0; else echo "ok: ${LIVRE_GB} GB livres"; fi
    if docker info >/dev/null 2>&1; then echo "ok: Docker responde"; else echo "FALHA: Docker não responde (rode 'colima restart')."; ok=0; fi
    if [ "$ok" = 1 ]; then
      "${DC[@]}" ps --format '{{.Name}} {{.State}}' 2>/dev/null | sed 's/^/contêiner: /' || true
      docker exec -e PGPASSWORD="${POSTGRES_PASSWORD:-}" $DB psql -h 127.0.0.1 -U supabase_admin -d "$BANCO" -tAc "select 1" >/dev/null 2>&1 && echo "ok: banco responde" || { echo "FALHA: banco não responde (rode 'scripts/local/local.sh subir')."; ok=0; }
    fi
    [ "$ok" = 1 ] && echo "doctor: ambiente pronto" || { echo "doctor: NÃO rode o robô antes de resolver."; exit 1; }
    ;;
  parar) docker_ok; "${DC[@]}" stop ;;
  status) docker_ok; "${DC[@]}" ps ;;
  *) echo "Uso: $0 <subir|baixar|restaurar|resetar|usuarios|dev|conferir|foto|doctor|parar|status>"; exit 1 ;;
esac
