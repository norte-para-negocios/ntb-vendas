# Deploy do web exige PASSOU do mesmo commit

O `deploy.sh` do servidor (Contabo) vive só lá e não foi tocado. Este repositório entrega o checador `scripts/exigir-passou.sh` e a mudança proposta abaixo.

## Fluxo na máquina de quem faz o push

1. `scripts/e2e/portao-deploy.sh` (completo, árvore limpa). Ao terminar com PASSOU grava `scripts/.passou/deploy-<commit>.passou.json`.
2. Migrations novas do commit já publicadas por `scripts/publicar-migration.sh` (cada uma deixa `migration-<arquivo>-<hash>.passou.json`, com `"aplicada": true`). O recibo só nasce depois de aplicar: cancelar na confirmação, falhar ou reprovar não deixa recibo, e recibo sem `aplicada: true` não vale.
3. `scripts/exigir-passou.sh --criar-tag [--base REF]` confere os recibos do commit (portão de deploy completo e uma migration nova ou mudada sem recibo recusa) e cria a tag `passou/<commit>`. A base da comparação é, nesta ordem: `--base`, a última tag `passou/*` que é ancestral do commit e, só se nunca houve tag, `origin/main`. Assim a conferência não some depois que a migration entra na `origin/main`. `--commit` exige o SHA completo (40 hexadecimais) e erro ao criar a tag é erro.

Antes da migration (publicação real): `scripts/portao/exportar-versoes-em-loja.sh` gera `contratos/versoes-em-loja.json` de `app_instances` (só leitura), e o `publicar-migration.sh` só aceita esse arquivo com `geradoEm` de no máximo 24 h e `fonte: "app_instances"`. O arquivo de exemplo que vem no repositório tem `fonte: "simulada"` e é recusado. A publicação real também exige o HEAD dentro da `origin/main` (rode `git fetch origin main` antes) e refaz o sha256 da migration imediatamente antes de aplicar.
4. `git push origin passou/<commit>` junto com o push do commit.

## Mudança proposta no `deploy.sh` do servidor (não aplicada)

Logo depois do `git pull`, antes do build:

```bash
git fetch --tags origin
git rev-parse -q --verify "refs/tags/passou/$(git rev-parse HEAD)" >/dev/null \
  || { echo "RECUSADO: commit $(git rev-parse --short HEAD) sem PASSOU (tag passou/<commit>). Rode o portão e crie a tag."; exit 1; }
```

Equivale a `scripts/exigir-passou.sh --tag`. Pelo que o AGENTS.md diz, o deploy é manual e com a loja fechada, então o OK do Joaquim continua sendo pedido antes. Aplicar no servidor só com o OK dele.

Limite honesto: a tag prova que o checador rodou na máquina de quem fez o push; não impede alguém de criar a tag à mão.
