// Testes da leitura das telas de relatório (ticket 20): amostras reais (copiadas do texto das telas da cópia local).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cent, lerKpisRelatorio, lerFormas, lerMesasBalcao, lerLinhasHistorico, lerKpisHistorico, lerTabela3, lerResumo, lerExcecoes, lerContagemNotas, lerPdfPainel } from './fat-telas.ts'

test('cent: formato brasileiro', () => {
  assert.equal(cent('R$ 1.234,56'), 123456)
  assert.equal(cent('R$ 0,05'), 5)
  assert.equal(cent(null), null)
})

test('KPIs da Visão geral', () => {
  const t = '\nFATURAMENTO\n\nR$ 147.621,10\n\n▲ 4062% vs. anterior\n\nCONTAS\n\n723\n\nTICKET MÉDIO\n\nR$ 204,18\n\nITENS VENDIDOS\n\n3630\n\nMESAS ATENDIDAS\n\n58\n\nTAXA DE SERVIÇO\n\nR$ 11.840,94\n\nCORTESIAS\n\nR$ 0,00\n\nMAIOR CONTA\n\nR$ 1.286,45\n\nITENS CANCELADOS\n\n551\n\nVALOR CANCELADO\n\nR$ 16.961,10\n'
  assert.deepEqual(lerKpisRelatorio(t), { faturamento: 14762110, contas: 723, ticket: 20418, itens: 3630, mesas: 58, taxa: 1184094, cortesia: 0, maior: 128645, canceladosQtd: 551, canceladosValor: 1696110 })
})

test('formas de pagamento e mesas x balcão', () => {
  const t = 'Formas de pagamento\n\nToque\n\nPDF\n\nTotal\n\nR$ 147.621,10\n\nCrédito · 396\n58%\nR$ 85.325,75\nDébito · 195\n19%\nR$ 28.065,38\nPIX · 144\n15%\nR$ 22.377,49\nVendas por categoria\n\nMesas × balcão\n\nMesas · 670 contas\n99%\nR$ 146.694,30\nBalcão · 53 contas\n1%\nR$ 926,80\n'
  assert.deepEqual(lerFormas(t), [{ rotulo: 'Crédito', contas: 396, centavos: 8532575 }, { rotulo: 'Débito', contas: 195, centavos: 2806538 }, { rotulo: 'PIX', contas: 144, centavos: 2237749 }])
  assert.deepEqual(lerMesasBalcao(t), { mesa: { contas: 670, centavos: 14669430 }, balcao: { contas: 53, centavos: 92680 } })
})

test('linhas e cartões do Histórico', () => {
  const t = 'Faturamento total\n\nR$ 237.694,31\n\nVendas realizadas\n\n1347\n\nTicket médio\n\nR$ 176,46\nHistórico de vendas\n1347 registros\n20/11/2026 23:11\tBalcão\tCliente Balcão\t1 item\tR$ 5,90\n20/11/2026 22:44\tMesaFuncionárioCortesia\tMesa 1\t3 itens\tR$ 50,40\n'
  assert.deepEqual(lerKpisHistorico(t), { faturamento: 23769431, vendas: 1347, ticket: 17646, registros: 1347 })
  assert.deepEqual(lerLinhasHistorico(t), [
    { dataHora: '20/11/2026 23:11', tipo: 'Balcão', cliente: 'Cliente Balcão', itens: 1, centavos: 590 },
    { dataHora: '20/11/2026 22:44', tipo: 'Mesa', cliente: 'Mesa 1', itens: 3, centavos: 5040 },
  ])
})

test('tabelas de 3 colunas (por produto e por operador)', () => {
  assert.deepEqual(lerTabela3('Produto\tQuantidade\tFaturamento\n[SEMENTE] Prato do dia\t2\tR$ 84,00\nSem registro\t3\tR$ 134,00\n'), [
    { nome: '[SEMENTE] Prato do dia', n: 2, centavos: 8400 }, { nome: 'Sem registro', n: 3, centavos: 13400 },
  ])
})

test('cartões do Resumo', () => {
  const t = 'Faturamento bruto\nHoje\n\nR$ 0,00\n\n-100,0%\nvs. ontem\nTicket médio\nR$ 0,00\nPedidos\n0\nPedidos de mesa\n0\nEsta semana\n\nR$ 27.134,21\n\n-1,6%\nvs. semana passada\nTicket médio\nR$ 202,49\nPedidos\n134\nPedidos de mesa\n131\nEste mês\n\nR$ 86.526,24\n\n-41,4%\nvs. mês passado\nTicket médio\nR$ 188,92\nPedidos\n458\nPedidos de mesa\n455\nTotal no período\n\nR$ 237.694,31\n\nTicket médio\n\nR$ 198,24\n\nNúmero de pedidos\n\n1199\n'
  const r = lerResumo(t)
  assert.deepEqual(r.hoje, { faturamento: 0, ticket: 0, pedidos: 0, pedidosMesa: 0 })
  assert.deepEqual(r.semana, { faturamento: 2713421, ticket: 20249, pedidos: 134, pedidosMesa: 131 })
  assert.deepEqual(r.mes, { faturamento: 8652624, ticket: 18892, pedidos: 458, pedidosMesa: 455 })
  assert.deepEqual(r.periodo, { total: 23769431, ticket: 19824, pedidos: 1199 })
})

test('exceções por operador e notas canceladas', () => {
  const t = 'Operador\tItens cancelados\tTaxa editada\tTotal\nClaudia\t3 · R$ 120,50\t—\t3\nBeto\t1 · R$ 10,00\t2\t3\n\nNotas fiscais canceladas no período: 1 (R$ 55,00).\n'
  const r = lerExcecoes(t)
  assert.equal(r.porOperador.length, 2)
  assert.deepEqual(r.porOperador[0], { operador: 'Claudia', celulas: { 'Itens cancelados': { qtd: 3, centavos: 12050 } }, total: 3 })
  assert.deepEqual(r.porOperador[1].celulas['Taxa editada'], { qtd: 2, centavos: 0 })
  assert.deepEqual(r.notasCanceladas, { qtd: 1, centavos: 5500 })
})

test('contagem das notas e números do PDF', () => {
  assert.deepEqual(lerContagemNotas('1206 notas\nTodas 1206\nAutorizadas 1200\nCanceladas 4\nEm contingência 0\nCom erro ou pendentes 2'), { todas: 1206, autorizadas: 1200, canceladas: 4, contingencia: 0, erro: 2, listadas: 1206 })
  const pdf = '\nTOTAL RECEBIDO                       CONTAS PAGAS                  TICKET MÉDIO                      ITENS VENDIDOS\n\nR$ 272,25                            9                             R$ 30,25                          22\nCARTÃO DE CRÉDITO                    CARTÃO DE DÉBITO              TAXA DE SERVIÇO                   VENDAS CANCELADAS\n\nR$ 39,96                             R$ 0,00                       R$ 29,32                          0\n\nFORMA                      TOTAL              %\n\nDinheiro            R$ 94,43             34,7%\nPIX               R$ 137,86              50,6%\nDébito               R$ 0,00             0,0%\nCrédito             R$ 39,96             14,7%\n'
  assert.deepEqual(lerPdfPainel(pdf), { recebido: 27225, contas: 9, ticket: 3025, itens: 22, taxa: 2932, formas: { CREDIT: 3996, DEBIT: 0, PIX: 13786, CASH: 9443 } })
})
