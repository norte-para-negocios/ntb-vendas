# Pendências de segurança do portão (decisão do Joaquim)

Itens das revisões de 08/12/2026 que NÃO foram corrigidos junto com os achados do portão, e por quê. Nenhum deles muda a operação das lojas hoje; mudar qualquer um mexe em produção e segue a Regra nº 1.

## M2. RLS de `app_instances` aberta à chave anônima

- Hoje: a policy `app_instances_anon_all` (migration 129) deixa a chave anônima ler, inserir, alterar e apagar qualquer linha. Foi assim de propósito: o app Windows (e o Android 1.0.55) grava a própria versão direto, sem sessão.
- Risco: qualquer um com a chave anônima (ela está dentro dos apps) pode apagar ou falsificar as versões. Isso engana o painel de versões e a lista que o exportador gera para o portão (`scripts/portao/exportar-versoes-em-loja.sh`): uma versão apagada sai da lista e o portão deixa de provar aquele app.
- Por que não foi corrigido aqui: fechar a escrita exige migration, e a ordem de publicação importa (Regra nº 1, item 2): primeiro os apps passam a gravar por uma função (`registrar_versao_app`, por exemplo, com `security definer` e validação), todas as lojas atualizam, só então a policy aberta é trocada. Se a policy fechar antes, os apps antigos deixam de informar a versão (o painel mostraria tudo "sem sinal") sem derrubar a operação, mas perde-se a visibilidade.
- Mitigação atual: o exportador só lê, o arquivo precisa ter menos de 24 h, e o Android que ainda não informa entra pela lista manual. Conferir o arquivo gerado contra o que o Joaquim sabe de cada loja antes de publicar.
- Decisão pendente: Joaquim.

## M3. `cancel_order_item_secure` e `transfer_items_secure` liberadas à chave anônima com a chave da loja ligada

- Hoje: as duas funções de baixo nível continuam com EXECUTE para a chave anônima. As versões `_v2` (com a conferência de quem chama) só protegem quem passa por elas; quem chamar a função de baixo nível direto contorna a conferência, mesmo com a chave `exigir_app_novo` ligada na loja.
- Por que não foi corrigido aqui: tirar o grant da chave anônima quebra qualquer app em loja que ainda chama essas funções direto. Isso só se sabe conferindo, na produção, quais apps em uso as chamam (o contrato do 1.2.121 e o do Android 1.0.54 mostram o que cada versão chama; a produção pode ter versões mais antigas).
- Como fechar com segurança: (1) conferir nos contratos de todas as versões em loja se alguma chama as funções direto; (2) se nenhuma chamar, tratar como as outras do envelope da 213 (função de baixo nível vira `_base`, o nome público confere a chave da loja); (3) provar no portão, com o plano de volta.
- Decisão pendente: Joaquim, depois de conferir a produção.

## Trava larga do `e2e/contrato/banco.sh` (portão e provas)

- Hoje: `e2e/contrato/portao.mts` (e `chave-por-loja.mts`) recusam rodar se QUALQUER processo tiver `contrato/banco.sh`, `contrato/gravar.sh` ou um roteiro `e2e/contrato|robo/*.mts` na linha de comando. Isso inclui, por exemplo, um `tail`, um `grep` ou um editor aberto com esse nome: o portão reprova por "outro robô está usando o banco" sem que haja robô nenhum.
- Por que ficou: foi feito assim de propósito em 07/12 (dois robôs restauraram o banco ao mesmo tempo e deram resultado falso); a trava errada para o lado seguro. Estreitar a regra (olhar só processos cujo comando começa em bash, node ou tsx e cujo diretório de trabalho é desta worktree) não é trivial e erra para o lado perigoso se sair mal. Quando acontecer, a mensagem lista os processos e o jeito é encerrá-los.
- Se quiser estreitar: usar `lsof -p` para o diretório de trabalho e uma lista de interpretadores, com teste de um `tail -F` inocente e de dois portões simultâneos.

## Notas dos achados corrigidos que dependem de decisão futura

- `norte_admin_svc` em `definir_trava_loja` (213): mantido, porque pertence ao norte-admin (a IA do dono). Ver o comentário na migration. Se o Joaquim decidir que o norte-admin nunca liga trava, basta remover o bloco `grant` e a volta atrás não muda.
- `PUBLICAR_SSH_KEY` não é validado por padrão (é caminho de arquivo, passado a `ssh -i`). Se algum dia vier de fonte não confiável, validar do mesmo jeito que o host.
