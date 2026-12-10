#!/usr/bin/env bash
# Gera contratos/versoes-em-loja.json a partir de app_instances (versões que as lojas estão rodando de verdade). SOMENTE LEITURA.
#   scripts/portao/exportar-versoes-em-loja.sh --local <postgresql://usuario@127.0.0.1:porta/banco> [--saida arquivo] [--dias 30]
#   scripts/portao/exportar-versoes-em-loja.sh --producao                                         [--saida arquivo] [--dias 30]
# O arquivo sai como { geradoEm, fonte: "app_instances", janelaDias, versoes: [{platform, app_version, loja, visto, maquinas}] }
# (maquinas = computadores/aparelhos daquela loja que rodam a versão; o portão usa loja, maquinas e visto para dizer QUEM segura a publicação).
# scripts/publicar-migration.sh só aceita esse arquivo com geradoEm de no máximo 24 h: rode este script logo antes de publicar.
#
# SEGURANÇA: uma única consulta SELECT, dentro de BEGIN READ ONLY e com default_transaction_read_only=on. Não grava nada no banco.
#   --local   : só aceita banco em 127.0.0.1/localhost/::1 (cópia ou banco de teste).
#   --producao: lê o banco do Contabo por ssh (docker exec supabase-db psql), com o mesmo host/chave do publicar-migration.sh
#               (PUBLICAR_SSH_HOST, PUBLICAR_SSH_KEY). Só rode com o OK do Joaquim (Regra nº 1, item 5: produção só com o OK dele).
# A janela (--dias, padrão 30) é "visto pela última vez": computador que sumiu há mais tempo não conta como "em loja".
# O Android que ainda não informa a versão (1.0.54) não aparece em app_instances: o portão soma a lista manual (lib/versoes-android-manual.ts).
# Sai 0 = arquivo gravado, 1 = falhou/sem nenhuma versão, 2 = uso errado.
set -uo pipefail
RAIZ="$(cd "$(dirname "$0")/../.." && pwd)"
MODO=""; URL=""; SAIDA="$RAIZ/contratos/versoes-em-loja.json"; DIAS=30
uso() { echo "uso: $0 (--local <url 127.0.0.1> | --producao) [--saida arquivo] [--dias N]"; exit 2; }
while [ $# -gt 0 ]; do
  case "$1" in
    --local) [ $# -ge 2 ] || uso; MODO=local; URL="$2"; shift 2 ;;
    --producao) MODO=producao; shift ;;
    --saida) [ $# -ge 2 ] || uso; SAIDA="$2"; shift 2 ;;
    --dias) [ $# -ge 2 ] || uso; DIAS="$2"; shift 2 ;;
    *) uso ;;
  esac
done
[ -n "$MODO" ] || uso
[[ "$DIAS" =~ ^[0-9]{1,3}$ ]] && [ "$DIAS" -ge 1 ] || { echo "--dias precisa ser um número de 1 a 999"; exit 2; }

SQL="begin read only;
select coalesce(json_agg(json_build_object('platform', platform, 'app_version', app_version, 'loja', loja, 'visto', visto, 'maquinas', maquinas) order by platform, app_version, loja), '[]'::json)
  from (select i.platform, i.app_version, coalesce(s.name, i.store_id::text) as loja, max(i.last_seen_at) as visto, array_agg(distinct i.machine order by i.machine) as maquinas
          from app_instances i left join stores s on s.id = i.store_id
         where i.last_seen_at > now() - interval '$DIAS days' and btrim(coalesce(i.app_version, '')) <> ''
         group by 1, 2, 3) x;
rollback;"

TMP="$(mktemp)"; trap 'rm -f "$TMP" "$TMP.json"' EXIT
if [ "$MODO" = local ]; then
  [[ "$URL" =~ ^postgres(ql)?://[^/@]*@(127\.0\.0\.1|localhost|\[::1\])(:[0-9]+)?/[A-Za-z0-9_]+$ ]] || { echo "RECUSADO: --local só aceita postgresql://usuario@127.0.0.1:porta/banco (sem parâmetros)"; exit 2; }
  PSQL_BIN="${PSQL:-$(command -v psql || ls /opt/homebrew/opt/postgresql@1*/bin/psql 2>/dev/null | tail -1)}"
  [ -x "${PSQL_BIN:-}" ] || { echo "psql não encontrado (defina PSQL)"; exit 1; }
  printf '%s\n' "$SQL" | PGOPTIONS='-c default_transaction_read_only=on' PGSERVICEFILE=/dev/null "$PSQL_BIN" "$URL" -X -q -At -v ON_ERROR_STOP=1 > "$TMP" || { echo "FALHOU: consulta ao banco local"; exit 1; }
else
  SSH_HOST="${PUBLICAR_SSH_HOST:-root@185.193.66.240}"; SSH_KEY="${PUBLICAR_SSH_KEY:-$HOME/.ssh/notebook_contabo_key}"
  [[ "$SSH_HOST" =~ ^[A-Za-z0-9_][A-Za-z0-9_.@:-]*$ ]] || { echo "RECUSADO: PUBLICAR_SSH_HOST inválido ('$SSH_HOST')"; exit 2; }
  printf '%s\n' "$SQL" | ssh -i "$SSH_KEY" "$SSH_HOST" "docker exec -i -e PGOPTIONS='-c default_transaction_read_only=on' supabase-db psql -U supabase_admin -d ntb_vendas -X -q -At -v ON_ERROR_STOP=1" > "$TMP" || { echo "FALHOU: consulta ao banco de produção"; exit 1; }
fi

# monta o arquivo (node: o JSON do banco entra por arquivo, nunca interpolado em código)
node -e '
  const fs = require("fs")
  const [tmp, saida, dias] = process.argv.slice(1)
  const linhas = JSON.parse(fs.readFileSync(tmp, "utf8").trim() || "[]")
  if (!Array.isArray(linhas) || linhas.length === 0) { console.error("FALHOU: app_instances não devolveu nenhuma versão na janela; arquivo NÃO gravado"); process.exit(1) }
  const out = { geradoEm: new Date().toISOString(), fonte: "app_instances", janelaDias: Number(dias), versoes: linhas }
  fs.writeFileSync(saida + ".tmp", JSON.stringify(out, null, 2) + "\n"); fs.renameSync(saida + ".tmp", saida)
  console.log(`Gravado ${saida}: ${linhas.length} linha(s) (versão x loja), janela de ${dias} dia(s).`)
' "$TMP" "$SAIDA" "$DIAS"
