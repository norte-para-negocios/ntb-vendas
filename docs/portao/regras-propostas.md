# Regras propostas para a pasta central (texto para o Joaquim colar)

A pasta `SISTEMA - NORTE CENTRAL/CLAUDE.md` e o `AGENTS.md` dela ficam fora do git: não foram editados. Sugestão de acréscimo à Regra nº 1, item 3:

> 3. **Migration só entra na produção por `scripts/publicar-migration.sh`**, uma por vez. Ele roda o portão de compatibilidade (apps em loja, plano de volta, função chamando função sumida), faz o backup, mostra o resumo e pede a confirmação do Joaquim na tela (digitar o número da migration). Só aplica com PASSOU e deixa o recibo (hash da migration e commit). Aplicar migration por `ssh` + `psql`, `aplicar-migration.mjs`, Supabase MCP ou qualquer outro caminho é proibido.
> 3b. **O deploy do web exige o PASSOU do mesmo commit** (`scripts/exigir-passou.sh`, tag `passou/<commit>`). Commit sem PASSOU, ou com migration sem recibo, não sobe.

E trocar, no Mapa/Cuidados, qualquer menção a aplicar migration direto pelo caminho acima. O `AGENTS.md` do Vendas (worktree `feat/portao-06-so-passou`) já traz essa regra.
