# Deploy do web exige PASSOU do mesmo commit

O `deploy.sh` do servidor (Contabo) vive só lá e não foi tocado. Este repositório entrega o checador `scripts/exigir-passou.sh` e a mudança proposta abaixo.

## Fluxo na máquina de quem faz o push

1. `scripts/e2e/portao-deploy.sh` (completo, árvore limpa). Ao terminar com PASSOU grava `scripts/.passou/deploy-<commit>.passou.json`.
2. Migrations novas do commit já publicadas por `scripts/publicar-migration.sh` (cada uma deixa `migration-<arquivo>-<hash>.passou.json`).
3. `scripts/exigir-passou.sh --criar-tag [--base origin/main]` confere os recibos do commit (portão de deploy completo e uma migration nova ou mudada sem recibo recusa) e cria a tag `passou/<commit>`.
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
