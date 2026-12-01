// Simulador LOCAL de SEFAZ (NFC-e) do ticket 21. Serve só em 127.0.0.1:3109, em HTTP puro (sem mTLS), e NUNCA fala com a internet nem lê
// certificado: recebe o XML que o Vendas assinou com o certificado descartável de .local-data/sefaz-sim/ e confere o que uma SEFAZ conferiria
// (chave de 44 dígitos com DV módulo 11, UF 29, modelo 65, CNPJ do emitente = CNPJ da chave, série e número batendo com a chave, assinatura,
// QR Code, vNF = itens - desconto + outros, pagamento cobrindo o total, duplicidade). Autoriza (cStat 100), consulta a chave, registra o
// cancelamento (evento 110111, cStat 135; segundo cancelamento 573). Tudo em memória: some ao parar o processo (e o reset apaga o resto).
// Como se liga/desliga: `npm run robo:sefaz` (liga) e Ctrl+C / `kill` (desliga); o Vendas só usa se .env.local tiver NTB_SEFAZ_SIMULADO=http://127.0.0.1:3109
// ATRÁS da trava do ticket 14 (as duas travas em 1). Sem a variável a NFC-e continua bloqueada.
import http from 'node:http'
import crypto from 'node:crypto'

export const PORTA_SEFAZ_SIMULADA = 3109
const NS = 'http://www.portalfiscal.inf.br/nfe'

export type ItemNotaSim = { cProd: string; xProd: string; qCom: string; vUnCom: string; vProd: string }
export type NotaSim = {
  chave: string; cUF: string; modelo: string; serie: number; numero: number; cnpj: string; tpAmb: string; vNF: string; vDesc: string; vOutro: string
  itens: ItemNotaSim[]; pagamentos: { tPag: string; vPag: string }[]; protocolo: string; recebidaEm: string; cancelada: boolean; protocoloCancelamento?: string
  assinada: boolean; temQrCode: boolean; xml: string
}
export type EstadoSim = { notas: Map<string, NotaSim>; rejeitadas: { chave: string | null; cStat: string; xMotivo: string; em: string }[]; eventos: { chave: string; tpEvento: string; protocolo: string; cStat: string; em: string }[]; consultas: { chave: string; cStat: string }[]; requisicoes: number }
export const novoEstado = (): EstadoSim => ({ notas: new Map(), rejeitadas: [], eventos: [], consultas: [], requisicoes: 0 })

/** Dígito verificador da chave (módulo 11, pesos 2..9 da direita para a esquerda). */
export function dvChave(base43: string): number {
  let soma = 0, peso = 2
  for (let i = base43.length - 1; i >= 0; i--) { soma += Number(base43[i]) * peso; peso = peso === 9 ? 2 : peso + 1 }
  const r = soma % 11
  return r === 0 || r === 1 ? 0 : 11 - r
}
const tag = (xml: string, nome: string) => xml.match(new RegExp(`<${nome}>([^<]*)</${nome}>`))?.[1] ?? ''
const todos = (xml: string, nome: string) => [...xml.matchAll(new RegExp(`<${nome}[ >][\\s\\S]*?</${nome}>`, 'g'))].map((m) => m[0])
const agora = () => new Date().toISOString().replace(/\.\d+Z$/, '-03:00')
const dec = (v: string) => Math.round(Number(v || '0') * 100)

function envelope(servico: string, corpo: string) {
  return `<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"><soap:Body><nfeResultMsg xmlns="${NS}/wsdl/${servico}">${corpo}</nfeResultMsg></soap:Body></soap:Envelope>`
}
function loteRejeitado(cStat: string, xMotivo: string, tpAmb = '1') {
  return envelope('NFeAutorizacao4', `<retEnviNFe versao="4.00" xmlns="${NS}"><tpAmb>${tpAmb}</tpAmb><verAplic>SIMULADA-NTB</verAplic><cStat>${cStat}</cStat><xMotivo>${xMotivo}</xMotivo><cUF>29</cUF><dhRecbto>${agora()}</dhRecbto></retEnviNFe>`)
}
function protNFe(n: { chave: string; protocolo: string; tpAmb: string; cStat: string; xMotivo: string }) {
  return `<protNFe versao="4.00"><infProt><tpAmb>${n.tpAmb}</tpAmb><verAplic>SIMULADA-NTB</verAplic><chNFe>${n.chave}</chNFe><dhRecbto>${agora()}</dhRecbto><nProt>${n.protocolo}</nProt><digVal>c2ltdWxhZG8=</digVal><cStat>${n.cStat}</cStat><xMotivo>${n.xMotivo}</xMotivo></infProt></protNFe>`
}
const protocoloNovo = (prefixo: string) => prefixo + String(Date.now()).slice(-9) + String(crypto.randomInt(0, 1_000_000)).padStart(6, '0').slice(0, 5)

/** Lê a NFC-e (um <NFe>) do SOAP de autorização. */
export function lerNota(nfeXml: string): Omit<NotaSim, 'protocolo' | 'recebidaEm' | 'cancelada'> | { erro: string } {
  const chave = nfeXml.match(/<infNFe[^>]*\sId="NFe(\d+)"/)?.[1] ?? ''
  if (!chave) return { erro: 'infNFe sem Id' }
  const emit = nfeXml.match(/<emit>[\s\S]*?<\/emit>/)?.[0] ?? ''
  const total = nfeXml.match(/<ICMSTot>[\s\S]*?<\/ICMSTot>/)?.[0] ?? ''
  const itens = todos(nfeXml, 'det').map((d) => ({ cProd: tag(d, 'cProd'), xProd: tag(d, 'xProd'), qCom: tag(d, 'qCom'), vUnCom: tag(d, 'vUnCom'), vProd: tag(d, 'vProd') }))
  const pagamentos = todos(nfeXml, 'detPag').map((p) => ({ tPag: tag(p, 'tPag'), vPag: tag(p, 'vPag') }))
  return {
    chave, cUF: tag(nfeXml, 'cUF'), modelo: tag(nfeXml, 'mod'), serie: Number(tag(nfeXml, 'serie')), numero: Number(tag(nfeXml, 'nNF')), cnpj: tag(emit, 'CNPJ'),
    tpAmb: tag(nfeXml, 'tpAmb'), vNF: tag(total, 'vNF'), vDesc: tag(total, 'vDesc'), vOutro: tag(total, 'vOutro'), itens, pagamentos,
    assinada: /<Signature[\s>]/.test(nfeXml) && /<SignatureValue>[^<]{20,}<\/SignatureValue>/.test(nfeXml), temQrCode: /<qrCode>[\s\S]+<\/qrCode>/.test(nfeXml), xml: nfeXml,
  }
}

/** Confere a nota como a SEFAZ conferiria. null = aceita; senão [cStat, motivo]. */
export function validarNota(n: ReturnType<typeof lerNota> & object, estado: EstadoSim): [string, string] | null {
  if ('erro' in n) return ['225', `Rejeicao: Falha no Schema XML (${n.erro})`]
  if (!/^\d{44}$/.test(n.chave)) return ['225', 'Rejeicao: Falha no Schema XML (chave de acesso)']
  if (dvChave(n.chave.slice(0, 43)) !== Number(n.chave[43])) return ['253', 'Rejeicao: Digito Verificador da chave de acesso composta invalida']
  if (n.chave.slice(0, 2) !== '29' || n.cUF !== '29') return ['226', 'Rejeicao: Codigo da UF do Emitente diverge da UF autorizadora']
  if (n.chave.slice(20, 22) !== '65' || n.modelo !== '65') return ['228', 'Rejeicao: Modelo da NF-e diferente de 55 ou 65']
  if (n.chave.slice(6, 20) !== n.cnpj) return ['236', 'Rejeicao: Chave de Acesso com CNPJ do emitente diferente do XML']
  if (Number(n.chave.slice(22, 25)) !== n.serie || Number(n.chave.slice(25, 34)) !== n.numero) return ['236', 'Rejeicao: Chave de Acesso com serie/numero diferente do XML']
  if (n.chave.slice(20, 22) === '65' && n.serie >= 900) return ['253', 'Rejeicao: Digito Verificador da chave de acesso composta invalida']
  if (!n.assinada) return ['297', 'Rejeicao: Assinatura difere do calculado']
  if (!n.temQrCode) return ['395', 'Rejeicao: Endereco do site da UF da Consulta por chave de acesso diverge do previsto / QR-Code ausente']
  if (!n.itens.length) return ['225', 'Rejeicao: Falha no Schema XML (sem itens)']
  const somaItens = n.itens.reduce((s, i) => s + dec(i.vProd), 0)
  if (somaItens - dec(n.vDesc) + dec(n.vOutro) !== dec(n.vNF)) return ['610', 'Rejeicao: Total da NF difere do somatorio dos valores compoe o valor Total da NF.']
  const pago = n.pagamentos.reduce((s, p) => s + dec(p.vPag), 0)
  if (pago < dec(n.vNF)) return ['898', 'Rejeicao: Valor dos pagamentos inferior ao valor total da NFC-e']
  // Mesma chave já autorizada = 204 (duplicidade). Mesmo emitente/modelo/série/número com OUTRA chave = 539 (duplicidade com diferença na chave), citando a chave já autorizada.
  const igual = estado.notas.get(n.chave)
  if (igual) return ['204', `Rejeicao: Duplicidade de NF-e [nProt:${igual.protocolo}]`]
  for (const o of estado.notas.values()) {
    // A SEFAZ real numera cada ambiente à parte (tpAmb 1 produção, 2 homologação): sem isso a 1ª nota de produção colidia com a nota 1 da homologação e o Vendas travava no retry de 539 (ticket 26).
    if (o.cnpj === n.cnpj && o.modelo === n.modelo && o.serie === n.serie && o.numero === n.numero && o.tpAmb === n.tpAmb) return ['539', `Rejeicao: Duplicidade de NF-e, com diferença na Chave de Acesso [chNFe:${o.chave}]`]
  }
  return null
}

export function processar(estado: EstadoSim, metodo: string, caminho: string, corpo: string): { status: number; tipo: string; corpo: string } {
  estado.requisicoes++
  if (metodo === 'GET' && caminho === '/__estado') {
    return { status: 200, tipo: 'application/json', corpo: JSON.stringify({ requisicoes: estado.requisicoes, notas: [...estado.notas.values()].map(({ xml: _x, ...r }) => r), rejeitadas: estado.rejeitadas, eventos: estado.eventos, consultas: estado.consultas }) }
  }
  if (metodo !== 'POST') return { status: 404, tipo: 'text/plain', corpo: 'nao encontrado' }
  const xml = (t: string) => ({ status: 200, tipo: 'application/soap+xml; charset=utf-8', corpo: t })

  if (caminho === '/ws/autorizacao') {
    const nfe = corpo.match(/<NFe[ >][\s\S]*?<\/NFe>/)?.[0]
    if (!nfe) return xml(loteRejeitado('225', 'Rejeicao: Falha no Schema XML (sem NFe)'))
    const n = lerNota(nfe)
    const rej = validarNota(n, estado)
    if (rej || 'erro' in n) {
      const [cStat, xMotivo] = rej ?? ['225', 'Rejeicao']
      estado.rejeitadas.push({ chave: 'chave' in n ? n.chave : null, cStat, xMotivo, em: agora() })
      // Rejeição de negócio vem com protNFe (cStat da nota); falha de schema/assinatura vem só no lote.
      if (['204', '539', '610', '898', '236', '253', '226', '228'].includes(cStat) && 'chave' in n) {
        return xml(envelope('NFeAutorizacao4', `<retEnviNFe versao="4.00" xmlns="${NS}"><tpAmb>${n.tpAmb}</tpAmb><verAplic>SIMULADA-NTB</verAplic><cStat>104</cStat><xMotivo>Lote processado</xMotivo><cUF>29</cUF><dhRecbto>${agora()}</dhRecbto>${protNFe({ chave: n.chave, protocolo: '', tpAmb: n.tpAmb, cStat, xMotivo })}</retEnviNFe>`))
      }
      return xml(loteRejeitado(cStat, xMotivo))
    }
    const ok = n as Exclude<typeof n, { erro: string }>
    const protocolo = protocoloNovo('3')
    estado.notas.set(ok.chave, { ...ok, protocolo, recebidaEm: agora(), cancelada: false })
    return xml(envelope('NFeAutorizacao4', `<retEnviNFe versao="4.00" xmlns="${NS}"><tpAmb>${ok.tpAmb}</tpAmb><verAplic>SIMULADA-NTB</verAplic><cStat>104</cStat><xMotivo>Lote processado</xMotivo><cUF>29</cUF><dhRecbto>${agora()}</dhRecbto>${protNFe({ chave: ok.chave, protocolo, tpAmb: ok.tpAmb, cStat: '100', xMotivo: 'Autorizado o uso da NF-e' })}</retEnviNFe>`))
  }

  if (caminho === '/ws/consulta') {
    const chave = tag(corpo, 'chNFe')
    const n = estado.notas.get(chave)
    const tpAmb = tag(corpo, 'tpAmb') || '1'
    let cStat = '217', mot = 'Rejeicao: NF-e nao consta na base de dados da SEFAZ', extra = ''
    if (n) {
      cStat = n.cancelada ? '101' : '100'; mot = n.cancelada ? 'Cancelamento de NF-e homologado' : 'Autorizado o uso da NF-e'
      extra = protNFe({ chave, protocolo: n.protocolo, tpAmb, cStat: n.cancelada ? '101' : '100', xMotivo: mot })
    }
    estado.consultas.push({ chave, cStat })
    return xml(envelope('NFeConsultaProtocolo4', `<retConsSitNFe versao="4.00" xmlns="${NS}"><tpAmb>${tpAmb}</tpAmb><verAplic>SIMULADA-NTB</verAplic><cStat>${cStat}</cStat><xMotivo>${mot}</xMotivo><cUF>29</cUF>${extra}</retConsSitNFe>`))
  }

  if (caminho === '/ws/evento') {
    const chave = tag(corpo, 'chNFe'), tpEvento = tag(corpo, 'tpEvento'), nProt = tag(corpo, 'nProt'), tpAmb = tag(corpo, 'tpAmb') || '1'
    const n = estado.notas.get(chave)
    let cStat = '135', mot = 'Evento registrado e vinculado a NF-e', protEv = protocoloNovo('3')
    if (tpEvento !== '110111') { cStat = '491'; mot = 'Rejeicao: evento nao suportado pelo simulador' ; protEv = '' }
    else if (!n) { cStat = '217'; mot = 'Rejeicao: NF-e nao consta na base de dados da SEFAZ'; protEv = '' }
    else if (n.cancelada) { cStat = '573'; mot = 'Rejeicao: Duplicidade de Evento'; protEv = '' }
    else if (n.protocolo !== nProt) { cStat = '222'; mot = 'Rejeicao: Protocolo de Autorizacao de Uso difere do cadastrado'; protEv = '' }
    else if (tag(corpo, 'xJust').length < 15) { cStat = '494'; mot = 'Rejeicao: justificativa curta'; protEv = '' }
    else { n.cancelada = true; n.protocoloCancelamento = protEv }
    estado.eventos.push({ chave, tpEvento, protocolo: protEv, cStat, em: agora() })
    return xml(envelope('NFeRecepcaoEvento4', `<retEnvEvento versao="1.00" xmlns="${NS}"><idLote>${tag(corpo, 'idLote')}</idLote><tpAmb>${tpAmb}</tpAmb><verAplic>SIMULADA-NTB</verAplic><cStat>128</cStat><xMotivo>Lote de Evento Processado</xMotivo><retEvento versao="1.00"><infEvento><tpAmb>${tpAmb}</tpAmb><verAplic>SIMULADA-NTB</verAplic><cOrgao>29</cOrgao><cStat>${cStat}</cStat><xMotivo>${mot}</xMotivo><chNFe>${chave}</chNFe><tpEvento>${tpEvento}</tpEvento><nSeqEvento>1</nSeqEvento><dhRegEvento>${agora()}</dhRegEvento>${protEv ? `<nProt>${protEv}</nProt>` : ''}</infEvento></retEvento></retEnvEvento>`))
  }
  return { status: 404, tipo: 'text/plain', corpo: 'servico desconhecido' }
}

/** Liga o servidor SÓ em 127.0.0.1. Devolve o estado (para os testes e o robô) e uma função de desligar. */
export function iniciarSefazSimulada(porta = PORTA_SEFAZ_SIMULADA, estado = novoEstado()): Promise<{ estado: EstadoSim; parar: () => Promise<void>; porta: number }> {
  const srv = http.createServer((req, res) => {
    let corpo = ''
    req.on('data', (c) => (corpo += c))
    req.on('end', () => {
      const r = processar(estado, req.method ?? 'GET', (req.url ?? '/').split('?')[0], corpo)
      res.writeHead(r.status, { 'Content-Type': r.tipo })
      res.end(r.corpo)
    })
  })
  return new Promise((resolve, reject) => {
    srv.on('error', reject)
    srv.listen(porta, '127.0.0.1', () => resolve({ estado, porta: (srv.address() as { port: number }).port, parar: () => new Promise((ok) => srv.close(() => ok())) }))
  })
}
