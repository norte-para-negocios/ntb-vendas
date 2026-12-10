// Contrato de uma versão do app: o que ela chama no servidor (função ou tabela, argumentos, com ou sem sessão) e o FORMATO do que volta.
// Funções puras (sem rede, sem navegador): o gravador alimenta `construirRoteiro`, o repetidor usa `resolverArgs` e `comparar`.
// Segredos (senha, token, CPF, e-mail) NUNCA são gravados: viram marcas ({$segredo}, {$mascarado}) ou referência à chamada que os gerou ({$de}).
import crypto from 'node:crypto'

export type Captura = {
  seq: number; metodo: string; url: string; corpo: unknown; auth: string; status: number; resposta: unknown
  cabecalhos?: Record<string, string>; falhou?: string; disp?: string
  /** Corpo grande: o gravador já calculou forma e hash e largou o conteúdo. */
  formaPre?: unknown; hashPre?: string
}
export type Ref = { $de: { chamada: number; caminho: string }; padrao?: string }
export type Chamada = {
  i: number; tipo: 'rpc' | 'tabela' | 'api' | 'outro'; nome: string; metodo: string; repetir: boolean
  auth: string; sessao: boolean; cabecalhos: Record<string, string>
  args: Record<string, any>; query?: [string, any][]; corpo?: any
  status: number; forma: unknown; hash: string; erro?: { codigo: string; mensagem: string }; vezes: number; falhou?: string; disp?: string
}
export type Roteiro = { chamadas: Chamada[] }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const UUID_G = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const DATA = /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}.*)?$/
const CPF = /\b\d{3}\.\d{3}\.\d{3}-\d{2}\b/g
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/
const CHAVE_SEGREDO = /senha|password|passwd|\bpin\b|secret|cpf|cnpj|documento|token|prova|authorization|apikey/i
const CHAVE_PESSOAL = /telefone|phone|fone|whats|email|e_mail/i

// ---------- forma ----------
export function forma(v: unknown): any {
  if (v === null || v === undefined) return 'null'
  if (typeof v === 'string') return UUID.test(v) ? 'uuid' : DATA.test(v) ? 'data' : 'string'
  if (typeof v === 'number' || typeof v === 'boolean') return typeof v
  if (Array.isArray(v)) return v.length ? [mesclar(v.map(forma))] : []
  const o = v as Record<string, unknown>
  return Object.fromEntries(Object.keys(o).sort().map((k) => [k, forma(o[k])]))
}
const ehObj = (x: any) => x && typeof x === 'object' && !Array.isArray(x)
function mesclar(fs: any[]): any {
  if (fs.every(ehObj)) {
    const chaves = [...new Set(fs.flatMap((f) => Object.keys(f).map((k) => k.replace(/\?$/, ''))))].sort()
    return Object.fromEntries(chaves.map((k) => {
      const tem = fs.filter((f) => k in f || `${k}?` in f)
      const opcional = tem.length < fs.length || fs.some((f) => `${k}?` in f)
      return [opcional ? `${k}?` : k, mesclar(tem.map((f) => f[k] ?? f[`${k}?`]))]
    }))
  }
  const rotulo = (f: any) => (Array.isArray(f) ? 'lista' : ehObj(f) ? 'objeto' : String(f))
  if (fs.every((f) => Array.isArray(f))) { const nao = fs.filter((f) => f.length).map((f) => f[0]); return nao.length ? [mesclar(nao)] : [] }
  const tipos = [...new Set(fs.flatMap((f) => (typeof f === 'string' ? f.split('|') : [rotulo(f)])))].sort()
  return tipos.join('|')
}

/** Texto curto de uma forma para a mensagem de diferença (um objeto inteiro estourava o limite do relatório e escondia o "veio"). */
function rotuloDaForma(f: any): string {
  if (f && typeof f === 'object' && !Array.isArray(f)) {
    const ks = Object.keys(f).map((k) => k.replace(/\?$/, ''))
    return `um objeto (${ks.length} ${ks.length === 1 ? 'campo' : 'campos'}: ${ks.slice(0, 3).join(', ')}${ks.length > 3 ? ', ...' : ''})`
  }
  return JSON.stringify(f)
}

/** Diferenças entre o formato gravado (esp) e o observado (obt). Lista vazia = mesmo formato. Lista vazia de um lado casa com qualquer lista. */
export function difForma(esp: any, obt: any, cam = '', opc: { chavesNovas?: boolean } = {}): string[] {
  if (typeof esp === 'string' || typeof obt === 'string') {
    if (typeof esp === 'string' && typeof obt === 'string') {
      // null sozinho não prova tipo (coluna que só veio vazia): casa com qualquer coisa, dos dois lados
      if (esp === 'null' || obt === 'null') return []
      const e = new Set(esp.split('|')); const o = obt.split('|').filter((t) => t !== 'null')
      return o.every((t) => e.has(t)) ? [] : [`forma ${cam || '(raiz)'}: era ${esp}, veio ${obt}`]
    }
    return [`forma ${cam || '(raiz)'}: era ${rotuloDaForma(esp)}, veio ${rotuloDaForma(obt)}`]
  }
  if (Array.isArray(esp) || Array.isArray(obt)) {
    if (!(Array.isArray(esp) && Array.isArray(obt))) return [`forma ${cam || '(raiz)'}: lista vs objeto`]
    return esp.length && obt.length ? difForma(esp[0], obt[0], `${cam}[]`, opc) : []
  }
  const out: string[] = []
  const E = new Map(Object.entries(esp).map(([k, v]) => [k.replace(/\?$/, ''), { v, opcional: k.endsWith('?') }]))
  const O = new Map(Object.entries(obt).map(([k, v]) => [k.replace(/\?$/, ''), v]))
  for (const [k, { v, opcional }] of E) {
    if (!O.has(k)) { if (!opcional) out.push(`forma ${cam}.${k}: sumiu`); continue }
    out.push(...difForma(v, O.get(k), cam ? `${cam}.${k}` : k, opc))
  }
  if (opc.chavesNovas) for (const k of O.keys()) if (!E.has(k)) out.push(`forma ${cam}.${k}: chave nova`)
  return out
}

/** Hash do conteúdo com ids e datas neutralizados (prova estrita de "mesma resposta" no mesmo banco). */
export function hashValor(v: unknown): string {
  const norm = (x: any): any => {
    if (typeof x === 'string') return UUID.test(x) ? '<uuid>' : DATA.test(x) ? '<data>' : x
    if (Array.isArray(x)) return x.map(norm)
    if (ehObj(x)) return Object.fromEntries(Object.keys(x).sort().map((k) => [k, typeof x[k] === 'string' && CHAVE_SEGREDO.test(k) ? '<segredo>' : norm(x[k])]))
    return x
  }
  // resposta que é só um número de 4 a 6 dígitos é PIN sorteado pelo servidor (finalize_table_secure): muda a cada repetição
  if (typeof v === 'string' && /^\d{4,6}$/.test(v)) v = '<pin>'
  return crypto.createHash('sha1').update(JSON.stringify(norm(v) ?? null)).digest('hex').slice(0, 16)
}

// ---------- caminhos ----------
function pegar(v: any, caminho: string): any {
  if (caminho === '') return v
  let atual = v
  for (const m of caminho.matchAll(/([^.[\]]+)|\[(\d+)\]/g)) {
    if (atual == null) return undefined
    atual = m[2] !== undefined ? atual[Number(m[2])] : atual[m[1]]
  }
  return atual
}
function achar(v: any, alvo: string, cam = ''): string | null {
  if (typeof v === 'string') return v === alvo ? cam : null
  if (Array.isArray(v)) { for (let i = 0; i < v.length; i++) { const r = achar(v[i], alvo, `${cam}[${i}]`); if (r !== null) return r } return null }
  if (ehObj(v)) { for (const k of Object.keys(v)) { const r = achar(v[k], alvo, cam ? `${cam}.${k}` : k); if (r !== null) return r } }
  return null
}
function folhas(v: any, f: (s: string) => void) {
  if (typeof v === 'string') f(v)
  else if (Array.isArray(v)) v.forEach((x) => folhas(x, f))
  else if (ehObj(v)) Object.values(v).forEach((x) => folhas(x, f))
}

// ---------- roteiro ----------
function classificar(url: string): { tipo: Chamada['tipo']; nome: string; query: [string, string][] } {
  const u = new URL(url)
  const query = [...u.searchParams.entries()] as [string, string][]
  if (/^\/rest\/v1\/?$/.test(u.pathname)) return { tipo: 'outro', nome: 'ping-api', query }
  if (u.pathname.startsWith('/rest/v1/rpc/')) return { tipo: 'rpc', nome: u.pathname.slice('/rest/v1/rpc/'.length), query }
  if (u.pathname.startsWith('/rest/v1/')) return { tipo: 'tabela', nome: u.pathname.slice('/rest/v1/'.length), query }
  if (u.pathname.startsWith('/api/')) return { tipo: 'api', nome: u.pathname, query }
  return { tipo: 'outro', nome: u.pathname, query }
}
/** Nome do aparelho do robô traz o e-mail do login (ex.: garcom.zz@ntb-teste.local-pc): fica só o que vem antes do @. */
export const limparDisp = (d: string) => d.replace(/([\w.+-]+)@[\w.-]+/g, '$1')
const limpaTexto = (s: string) => s.replace(CPF, '<CPF>').slice(0, 200)

export function construirRoteiro(caps: Captura[], opc: { segredos: Record<string, string> }): Roteiro {
  const ordenadas = [...caps].sort((a, b) => a.seq - b.seq)
  const vistosResp = new Map<string, { chamada: number; caminho: string }>() // valor (de resposta) -> onde nasceu
  const vistosReq = new Set<string>() // valores que o próprio app já mandou (são dele: ficam literais)
  const chamadas: Chamada[] = []
  const ultimaIdx = () => chamadas.length

  const mascararValor = (chave: string, v: any): any => {
    if (v === null || v === undefined || typeof v === 'number' || typeof v === 'boolean') return v
    if (Array.isArray(v)) return v.map((x) => mascararValor(chave, x))
    if (ehObj(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, mascararValor(k, x)]))
    let s = v as string
    if (opc.segredos[s]) return { $segredo: opc.segredos[s] }
    const sens = CHAVE_SEGREDO.test(chave)
    const origem = vistosResp.get(s)
    if (origem && s.length >= 16 && !vistosReq.has(s)) return { $de: { ...origem }, ...(UUID.test(s) ? { padrao: s } : {}) } satisfies Ref
    if (sens) return { $mascarado: /cpf|cnpj|documento/i.test(chave) ? 'documento' : /token/i.test(chave) ? 'token' : /prova/i.test(chave) ? 'prova' : 'senha' }
    if (CHAVE_PESSOAL.test(chave) || EMAIL.test(s)) return { $mascarado: 'pessoal' }
    s = s.replace(CPF, '<CPF>')
    // texto que carrega ids gerados antes (ex.: in.(a,b), eq.<uuid>) vira modelo
    const achados = [...s.matchAll(UUID_G)].filter((m) => vistosResp.has(m[0]) && !vistosReq.has(m[0]))
    if (achados.length) {
      const partes: any[] = []; let pos = 0
      for (const m of achados) {
        if (m.index! > pos) partes.push(s.slice(pos, m.index))
        partes.push({ $de: { ...vistosResp.get(m[0])! }, padrao: m[0] }); pos = m.index! + m[0].length
      }
      if (pos < s.length) partes.push(s.slice(pos))
      return { $modelo: partes }
    }
    return s
  }

  for (const c of ordenadas) {
    const { tipo, nome, query } = classificar(c.url)
    const corpo = c.corpo && typeof c.corpo === 'object' ? c.corpo : c.corpo ?? null
    const args = tipo === 'rpc' && ehObj(corpo) ? mascararValor('', corpo) : {}
    const q = query.map(([k, v]) => [k, mascararValor(k, v)] as [string, any])
    const corpoGrav = tipo === 'rpc' ? undefined : corpo === null ? undefined : mascararValor('', corpo)
    const sessao = tipo === 'rpc' && ehObj(corpo) && Object.entries(corpo as object).some(([k, v]) => /^p_token$|token_sessao|session_token/i.test(k) && v != null && v !== '')
    const resp = c.resposta
    const erro = c.status >= 400 && ehObj(resp) ? { codigo: String((resp as any).code ?? (resp as any).error ?? c.status), mensagem: limpaTexto(String((resp as any).message ?? (resp as any).msg ?? '')) } : undefined
    const nova: Chamada = {
      i: ultimaIdx(), tipo, nome, metodo: c.metodo, repetir: (tipo === 'rpc' || tipo === 'tabela') && !c.falhou,
      auth: c.auth, sessao, cabecalhos: c.cabecalhos ?? {}, args, ...(q.length ? { query: q } : {}), ...(corpoGrav !== undefined ? { corpo: corpoGrav } : {}),
      status: c.status, forma: c.formaPre ?? forma(resp), hash: c.hashPre ?? hashValor(resp), ...(erro ? { erro } : {}), vezes: 1, ...(c.falhou ? { falhou: c.falhou } : {}), ...(c.disp ? { disp: limparDisp(c.disp) } : {}),
    }
    const ant = chamadas[chamadas.length - 1]
    const assin = (x: Chamada) => JSON.stringify([x.tipo, x.nome, x.metodo, x.args, x.query, x.corpo, x.status, x.hash, x.auth, x.falhou, x.disp])
    if (ant && nova.metodo === 'GET' && assin(ant) === assin(nova)) { ant.vezes += 1 } else chamadas.push(nova)
    // aprende: o que o app mandou é dele; o que o servidor devolveu pode ser referenciado depois
    // valor que o app mandou antes de o servidor devolvê-lo é do app (fica literal); o que nasceu no servidor continua referência a cada uso
    const doApp = (s: string) => { if (!vistosResp.has(s)) vistosReq.add(s) }
    folhas(corpo, doApp)
    for (const [, v] of query) { doApp(v); for (const m of v.matchAll(UUID_G)) doApp(m[0]) }
    if (resp !== null && resp !== undefined) {
      const idx = chamadas.length - 1
      folhas(resp, (s) => { if (s.length >= 16 && !vistosResp.has(s) && !vistosReq.has(s)) vistosResp.set(s, { chamada: idx, caminho: achar(resp, s) ?? '' }) })
    }
  }
  return { chamadas }
}

// ---------- repetição ----------
/** Troca as marcas pelos valores desta repetição: {$de} pega da resposta desta repetição, {$segredo} da tabela local de logins. */
export function resolverArgs(v: any, respostas: unknown[], segredos: Record<string, string>): any {
  if (Array.isArray(v)) return v.map((x) => resolverArgs(x, respostas, segredos))
  if (!ehObj(v)) return v
  if ('$de' in v) { const r = pegar(respostas[v.$de.chamada], v.$de.caminho); return r !== undefined && r !== null ? r : v.padrao }
  if ('$segredo' in v) return segredos[v.$segredo] ?? `invalida-${v.$segredo}`
  if ('$mascarado' in v) return `mascarado-${v.$mascarado}`
  if ('$modelo' in v) return v.$modelo.map((p: any) => (typeof p === 'string' ? p : String(resolverArgs(p, respostas, segredos)))).join('')
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, resolverArgs(x, respostas, segredos)]))
}

/** Compara o que a chamada gravada devolveu com o que voltou agora. Lista vazia = igual. `estrito` também confere o conteúdo (hash). */
export function comparar(c: Chamada, obtido: { status: number; resposta: unknown }, opc: { estrito?: boolean; chavesNovas?: boolean } = {}): string[] {
  const out: string[] = []
  if (c.status !== obtido.status) out.push(`status ${c.status} -> ${obtido.status}`)
  out.push(...difForma(c.forma, forma(obtido.resposta), '', opc))
  if (opc.estrito && !out.length && c.hash !== hashValor(obtido.resposta)) out.push('valor: o conteúdo mudou (mesma forma)')
  return out
}
