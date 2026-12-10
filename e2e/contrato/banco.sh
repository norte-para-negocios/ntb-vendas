#!/usr/bin/env bash
# Banco de prova do contrato e do portão: o backup noturno DA PRODUÇÃO, restaurado na cópia local. SÓ 127.0.0.1. Nunca escreve na produção.
# Uso: e2e/contrato/banco.sh <refazer|instantaneo|restaurar|aplicar|consultar|status>
#   refazer   = refaz o instantâneo `ntb_vendas_contrato_base` a partir do backup noturno MAIS NOVO da produção, sem simular nada:
#               1) scripts/local/local.sh baixar    (só LEITURA no servidor: ls + scp do backup que já existe; nenhum pg_dump novo)
#               2) scripts/local/local.sh restaurar (restore + limpar-segredos + logins e cenários de teste; recusa copia sem marca de limpeza)
#               3) roda ANALYZE (estatísticas como na produção), tira o instantâneo e grava junto dele, como comentário do banco, o registro { origem: "produção", backup_nome, backup_data,
#                  backup_bytes, backup_sha256, criado_em }. backup_data é a hora em que o pg_dump foi feito (cabeçalho do próprio dump).
#               O portão (portao.mts) e o publicar-migration.sh recusam registro ausente, de outra origem ou com mais de 24 h.
#               O instantâneo novo só substitui o antigo no fim, depois de pronto (falha no meio não deixa a cópia sem instantâneo).
#   instantaneo = imprime o registro (JSON, uma linha). Sem instantâneo ou sem registro: nada na saída e código 2.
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
    echo "RECUSADO: 'preparar' simulava a volta da 198 numa cópia velha e foi aposentado. Use '$0 refazer' (backup noturno da produção, sem simular nada)."; exit 2
    ;;
  refazer)
    # o instantâneo é da cópia compartilhada: as pilhas (pilha.sh) o copiam dela. Refazer dentro de uma pilha deixaria a cópia compartilhada velha.
    [ -z "${NTB_PILHA:-}" ] || { echo "RECUSADO: 'refazer' só vale na cópia compartilhada (sem NTB_PILHA). Refaça lá e depois rode 'pilha.sh criar' para a pilha copiar o instantâneo novo."; exit 2; }
    # 1) baixar (leitura) e 2) restaurar: os dois scripts já existentes da cópia local; este aqui só confere e tira o instantâneo.
    DUMPS="$DADOS/dump"; mkdir -p "$DUMPS"
    "$RAIZ/scripts/local/local.sh" baixar
    DUMP="$(ls -t "$DUMPS"/vendas-2*.dump 2>/dev/null | head -1 || true)"
    [ -n "$DUMP" ] && [ -n "$(find "$DUMP" -mmin -30 2>/dev/null)" ] || { echo "RECUSADO: o 'baixar' não deixou um dump novo em $DUMPS (nada foi feito além de ler o servidor)."; exit 1; }
    NOME="$(basename "$DUMP")"
    case "$NOME" in *[!A-Za-z0-9._-]*) echo "RECUSADO: nome de backup estranho ($NOME)"; exit 1 ;; esac
    # hora em que o pg_dump foi feito: cabeçalho do próprio dump ("; Archive created at 2026-12-09 03:30:01 -03"). O pg_restore imprime esses campos com a
    # sigla de fuso de QUEM LÊ (a cópia diz -03, o contêiner diz UTC), então a sigla não prova nada: os campos são tratados como UTC, que é a leitura
    # mais antiga possível (conservadora: nunca faz o backup parecer mais novo do que é). O dia tem de bater com o do nome do arquivo.
    CRIADO="$(docker exec -i "$DB" pg_restore -l < "$DUMP" | sed -n 's/^; Archive created at //p' | head -1)"
    [ -n "$CRIADO" ] || { echo "RECUSADO: o dump $NOME não diz quando foi feito (cabeçalho sem 'Archive created at'). Sem a data não há como provar que é recente."; exit 1; }
    BACKUP_DATA="$(node -e 'const m=process.argv[1].match(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})/); if(!m){process.exit(1)}; const d=new Date(`${m[1]}T${m[2]}Z`); if(isNaN(d)){process.exit(1)}; if(!process.argv[2].includes(m[1])){console.error("o dia do cabeçalho ("+m[1]+") não bate com o nome do arquivo");process.exit(1)}; console.log(d.toISOString())' "$CRIADO" "$NOME")" \
      || { echo "RECUSADO: não entendi a data do dump ('$CRIADO') ou ela não bate com o nome $NOME"; exit 1; }
    BYTES="$(wc -c < "$DUMP" | tr -d ' ')"; SHA="$(shasum -a 256 "$DUMP" | cut -d' ' -f1)"
    "$RAIZ/scripts/local/local.sh" restaurar
    # restore com erro = banco incompleto (função sumida, grant faltando): a prova ficaria enganosa. Erros esperados e inofensivos de roles/extensões são ignorados.
    ERROS="$(grep -i 'error' "$DADOS/restaura.log" 2>/dev/null | grep -vi -E 'already exists|role .* does not exist|must be owner of (extension|event trigger)|extension .* (does not exist|is not available)' || true)"
    [ -z "$ERROS" ] || { echo "RECUSADO: o restore do backup teve erros que podem deixar o banco incompleto (instantâneo NÃO feito). Primeiros:"; printf '%s\n' "$ERROS" | head -8; echo "Veja $DADOS/restaura.log"; exit 1; }
    # a marca de limpeza (limpar-segredos.sql) tem de estar no banco restaurado antes de virar instantâneo
    [ "$(psql_ -d "$BANCO" -tAc "select 1 from ntb_local.copia_limpa where id = 1" 2>/dev/null)" = 1 ] || { echo "RECUSADO: o banco restaurado não tem a marca de 'cópia limpa'. Instantâneo NÃO feito."; exit 1; }
    # estatísticas do planejador: o pg_restore não deixa nenhuma e a produção tem (autovacuum). Sem elas a cópia escolhe planos ruins e o histórico de vendas
    # (fetch_sales_history_secure sem datas) estoura o statement_timeout só aqui (visto em 09/12/2026: 200 -> 500 "canceling statement due to statement timeout").
    psql_ -d "$BANCO" -c "analyze"
    META="$(node -e 'console.log(JSON.stringify({origem:"produção",backup_nome:process.argv[1],backup_data:process.argv[2],backup_bytes:Number(process.argv[3]),backup_sha256:process.argv[4],criado_em:new Date().toISOString()}))' "$NOME" "$BACKUP_DATA" "$BYTES" "$SHA")"
    case "$META" in *\'*) echo "RECUSADO: registro com aspas simples"; exit 1 ;; esac
    NOVO="${BASE}_novo"
    parar_api
    psql_ -d postgres -c "select pg_terminate_backend(pid) from pg_stat_activity where datname='$BANCO' and pid <> pg_backend_pid()" >/dev/null
    psql_ -d postgres -c "drop database if exists $NOVO with (force)"
    psql_ -d postgres -c "create database $NOVO template $BANCO owner supabase_admin"
    psql_ -d postgres -c "comment on database $NOVO is '$META'"
    psql_ -d postgres -c "drop database if exists $BASE with (force)"
    psql_ -d postgres -c "alter database $NOVO rename to $BASE"
    subir_api
    echo "Instantâneo $BASE refeito do backup $NOME (feito em $BACKUP_DATA, $BYTES bytes, origem produção)."
    ;;
  instantaneo)
    existe "$BASE" || { echo "sem instantâneo: rode '$0 refazer'" >&2; exit 2; }
    META="$(psql_ -d postgres -tAc "select coalesce(shobj_description(oid,'pg_database'),'') from pg_database where datname='$BASE'")"
    [ -n "$META" ] || { echo "o instantâneo existe mas não tem registro de origem: rode '$0 refazer'" >&2; exit 2; }
    printf '%s\n' "$META"
    ;;
  restaurar)
    existe "$BASE" || { echo "sem instantâneo: rode '$0 refazer'"; exit 2; }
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
    existe "$BASE" && echo "registro: $(psql_ -d postgres -tAc "select coalesce(shobj_description(oid,'pg_database'),'(sem registro)') from pg_database where datname='$BASE'")"
    ;;
  *) echo "Uso: $0 <refazer|instantaneo|restaurar|aplicar|consultar|status>"; exit 2 ;;
esac
