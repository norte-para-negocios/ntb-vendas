# Portão de migration: comparar com a base (10/12/2026)

## Por quê
O contrato gravado (`contratos/vendas-1.2.121.json`) foi feito contra outro estado de dados. O banco real da produção
(instantâneo do backup noturno) tem dados que mudam a forma de algumas respostas (ex.: `fetch_kitchen_orders_secure` devolve
`order.tables` como `null|objeto` por causa de um item de balcão antigo; `fetch_sales_history_secure` estoura o tempo de vez em quando).
Uma migration vazia (`select 1`) dava as mesmas diferenças que a 213. Decisão do Joaquim: **comparar com a base**.

## Como funciona (e2e/contrato/portao.mts, lógica pura em portao.ts)
1. **Base** = as mesmas chamadas (sessão nova, sessão antiga, aparelho no app anterior) no MESMO instantâneo, com uma migration neutra (`select 1`).
   Rodada **uma vez** por instantâneo + contratos + opções e guardada em `.local-data/portao-base/<chave>.json` (fora do git). A chave leva o sha256
   do backup e o `criado_em` do instantâneo: instantâneo novo = base nova (as antigas são apagadas). `--refazer-base` força.
2. **Com a migration**: a mesma repetição (mais o plano de volta, comparado com a base de sessão nova).
3. **Diferença**, chamada a chamada (`compararComBase`):
   - responde igual ao contrato: ok;
   - falha, mas **idêntica** na base (status, código do erro, categoria e forma normalizada iguais): **"já existente sem a migration"**, entra no relatório com contagem, não reprova;
   - falha e passava na base; ou falhava na base de outro jeito; ou não há registro na base: **piorou, reprova**.
4. **Tempo esgotado** (57014, 504, 408, erro de rede, 500 com "timeout") é repetido até 3 vezes, nos dois lados (`executor.ts`). Estourou só com a migration e não na base: reprova, com o número de tentativas no motivo. Estourou igual nos dois: já existente.
5. A base **nunca relaxa o comparador de forma**: a chamada continua "quebrada" contra o contrato; só deixa de reprovar por ser idêntica à da base. Não existe regra geral "aceitar `null|objeto`".
6. Catálogo (função/argumento/permissão da chave anon): o "antes" já era a base; inalterado.

## O que sai
- Relatório de texto: linha "Base comparada" e a seção "Já existentes sem a migration" (agrupada, com contagem).
- Relatório JSON (`--relatorio`): `base_comparada: true`, `base` (origem guardada/nova, chave), `ja_existentes_total`, `ja_existentes` (lista),
  `chamadas_repetidas_por_tempo_esgotado`, além de `instantaneo` (backup_nome/data).
- Recibo PASSOU (`scripts/publicar-migration.sh`): `base_comparada` e `ja_existentes`, mais `backup_origem/nome/data`.
  O publicar **recusa** relatório de portão sem `base_comparada: true` (portão antigo não vale como prova).

## Limites conhecidos
- Chamada que falha igual nos dois lados esconde uma piora que **não** muda status, código, categoria nem forma (ex.: valor errado dentro da mesma forma). O modo `--estrito-valor` compara conteúdo contra o contrato, não contra a base.
- A idade do instantâneo usa a data do cabeçalho do dump lida como UTC (conservador, ver `banco.sh`): o backup das 03:30 de Brasília vale até 00:30 do dia seguinte, e entre 00:30 e 03:30 o portão recusa até haver backup novo.
- Tempo esgotado que some na segunda tentativa na base e fica nas 3 com a migration reprova (pode ser falso positivo de máquina cheia: rode de novo com a máquina parada).

## Revisão do Opus: o que foi corrigido e o que ainda é limite

Corrigido:
- **Mesma falha = mesma mensagem.** Além de status, código, categoria e forma, a comparação usa o texto do erro (ids e números tirados). Um `success:false` com outro motivo é "piorou".
- **Função sumida / sem grant nunca é "já existente"**, mesmo se a base também falhar (restore incompleto).
- **`banco.sh refazer` recusa dentro de pilha** (`NTB_PILHA`); `pilha.sh criar` recopia se o registro do instantâneo mudou.
- **`refazer` recusa restore com erro** (ignora só "already exists", papéis e extensões).
- **`publicar-migration.sh` reprova publicação real sem relatório do portão.**
- Cache da base passou para a versão 2 (formato novo).

Limites que continuam (não bloqueiam, mas é bom saber):
- O teto de "já existentes" não é limitado: muitas falhas antigas na base ficam só listadas no relatório (coberturas perdidas nelas não reprovam).
- A chave do cache da base não leva o hash dos arquivos do comparador; mudou o comparador sem mudar `VERSAO_BASE`, use `--refazer-base`.
- Timeout repetido até 3x sem pausa entre as tentativas.
