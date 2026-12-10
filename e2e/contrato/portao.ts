// Portão de migration, parte pura (sem banco, sem rede): versões em loja, ponto de corte da sessão antiga, conferência da assinatura das funções
// no catálogo, diagnóstico de cada diferença e o texto do relatório. O executor (portao.mts) liga isto ao banco local e ao repetidor.
import path from 'node:path'
import { forma, type Chamada } from './contrato.ts'
import { compararVersoes } from '../../lib/versoesPorLoja.ts'

export type Plataforma = 'windows' | 'android'
/** Onde a versão roda: loja, quando foi vista pela última vez (app_instances.last_seen_at) e em quais computadores (app_instances.machine). */
export type OndeRoda = { loja: string; visto?: string; maquinas?: string[] }
export type VersaoEmLoja = { plataforma: Plataforma; versao: string; lojas: string[]; onde?: OndeRoda[] }

// ---------- versões em loja ----------
/** Linhas de `app_instances` (platform, app_version, e opcionalmente o nome da loja em `loja`) ou {plataforma, versao, lojas?}. */
export function lerVersoes(linhas: any[]): VersaoEmLoja[] {
  const m = new Map<string, VersaoEmLoja>()
  for (const l of linhas) {
    const versao = String(l.app_version ?? l.versao ?? '').trim()
    if (!versao) throw new Error(`linha sem versão: ${JSON.stringify(l)}`)
    const plataforma = String(l.platform ?? l.plataforma ?? 'windows').toLowerCase() as Plataforma
    const k = `${plataforma}|${versao}`
    const v = m.get(k) ?? { plataforma, versao, lojas: [] }
    const lojas = [...(Array.isArray(l.lojas) ? l.lojas : []), ...(l.loja ? [l.loja] : [])]
    for (const x of lojas) if (!v.lojas.includes(x)) v.lojas.push(x)
    if (l.loja && (l.visto || l.maquinas || l.machine)) {
      const maq = [...(Array.isArray(l.maquinas) ? l.maquinas : []), ...(l.machine ? [l.machine] : [])].map(String)
      const o = (v.onde ??= []).find((x) => x.loja === l.loja) ?? (v.onde.push({ loja: l.loja }), v.onde[v.onde.length - 1])
      if (l.visto && (!o.visto || Date.parse(l.visto) > Date.parse(o.visto))) o.visto = String(l.visto)
      if (maq.length) o.maquinas = [...new Set([...(o.maquinas ?? []), ...maq])].sort()
    }
    m.set(k, v)
  }
  return ordenar([...m.values()].map((v) => ({ ...v, lojas: [...v.lojas].sort((a, b) => a.localeCompare(b, 'pt')), ...(v.onde ? { onde: [...v.onde].sort((a, b) => a.loja.localeCompare(b.loja, 'pt')) } : {}) })))
}
/** Arquivo de versões em loja: o objeto { geradoEm, fonte, versoes } do exportador, ou a lista solta antiga (fonte "desconhecida"). */
export type ArquivoVersoes = { versoes: VersaoEmLoja[]; fonte: string; geradoEm: string | null }
export function lerArquivoVersoes(conteudo: unknown): ArquivoVersoes {
  if (Array.isArray(conteudo)) return { versoes: lerVersoes(conteudo), fonte: 'desconhecida', geradoEm: null }
  if (conteudo && typeof conteudo === 'object' && Array.isArray((conteudo as any).versoes)) {
    const c = conteudo as any
    return { versoes: lerVersoes(c.versoes), fonte: String(c.fonte ?? 'desconhecida'), geradoEm: c.geradoEm ? String(c.geradoEm) : null }
  }
  throw new Error('arquivo de versões em loja: esperado { geradoEm, fonte, versoes: [...] } (gere com scripts/portao/exportar-versoes-em-loja.sh)')
}
const ordenar = (v: VersaoEmLoja[]) => v.sort((a, b) => a.plataforma.localeCompare(b.plataforma) || compararVersoes(a.versao, b.versao))

/** Android: lista manual (loja -> versão confirmada) mais a versão mais nova publicada. */
export function versoesAndroid(manual: Record<string, { versao: string; confirmadoEm?: string }>, maisNova?: string): VersaoEmLoja[] {
  const m = new Map<string, VersaoEmLoja>()
  for (const [loja, x] of Object.entries(manual)) {
    const v = m.get(x.versao) ?? { plataforma: 'android' as const, versao: x.versao, lojas: [] }
    v.lojas.push(loja); if (x.confirmadoEm) (v.onde ??= []).push({ loja, visto: x.confirmadoEm })
    m.set(x.versao, v)
  }
  if (maisNova && !m.has(maisNova)) m.set(maisNova, { plataforma: 'android', versao: maisNova, lojas: [] })
  return ordenar([...m.values()])
}

/** Nomes de arquivo possíveis do contrato da versão (dentro de contratos/). */
export function caminhosDoContrato(v: VersaoEmLoja): string[] {
  return v.plataforma === 'windows' ? [`vendas-${v.versao}.json`] : [`android-${v.versao}.json`, `vendas-android-${v.versao}.json`]
}

/** Versão em loja (Windows ou Android) sem contrato gravado = achado que reprova: o portão não pode provar o que não conhece. */
export function achadosSemContrato(versoes: VersaoEmLoja[], existe: (nomeDoArquivo: string) => boolean): Achado[] {
  return versoes.filter((v) => !caminhosDoContrato(v).some(existe)).map((v) => ({
    versao: v, roteiro: '-', i: -1, nome: '-', modo: 'nova' as Modo, categoria: 'sem_contrato' as Categoria,
    detalhe: `falta ${caminhosDoContrato(v).map((f) => `contratos/${f}`).join(' ou ')}. Grave o contrato dessa versão (e2e/contrato/gravar.sh + montar.mts) ou tire-a da lista se nenhuma loja a usa mais`,
  }))
}

// ---------- sessão aberta antes da migration ----------
const ehLogin = (nome: string) => /^authenticate_/.test(nome) || nome === 'verify_store_staff_password_secure'
const CAMINHO_DE_SESSAO = /token|prova|session/i
/** A migration entra depois dos logins do começo do roteiro (primeiro quarto): o que vier depois usa sessão aberta antes dela. Devolve o índice de corte (0 = sem corte). */
export function pontoDeCorte(chamadas: Chamada[]): number {
  const limite = Math.ceil(chamadas.length * 0.25)
  let corte = 0
  chamadas.forEach((c, idx) => { if (idx < limite && c.tipo === 'rpc' && c.nome.startsWith('authenticate_') && c.status < 400) corte = idx + 1 })
  return corte
}
function refs(v: any, f: (r: { chamada: number; caminho: string }) => void) {
  if (Array.isArray(v)) v.forEach((x) => refs(x, f))
  else if (v && typeof v === 'object') { if (v.$de) f(v.$de); else Object.values(v).forEach((x) => refs(x, f)); if (v.$modelo) refs(v.$modelo, f) }
}
/** Índices (>= corte) das chamadas que mandam token ou prova nascidos num login anterior ao corte. */
export function chamadasComSessaoAntiga(chamadas: Chamada[], corte: number): number[] {
  const out: number[] = []
  for (const c of chamadas) {
    if (c.i < corte) continue
    let usa = false
    refs([c.args, c.query, c.corpo], (r) => {
      const origem = chamadas[r.chamada]
      if (r.chamada < corte && origem && ehLogin(origem.nome) && CAMINHO_DE_SESSAO.test(r.caminho)) usa = true
    })
    if (usa) out.push(c.i)
  }
  return out
}

// ---------- assinatura no catálogo ----------
export type LinhaPg = { nome: string; args: string[]; modos: string[] | null; comPadrao: number; anon: boolean }
export type Estado = 'ok' | 'funcao_sumida' | 'assinatura_mudou' | 'sem_grant'
const FALTANDO = ['PGRST202', '42883']
/** Como o PostgREST escolhe a função: todo argumento que o app manda existe na função e todo argumento obrigatório da função vem do app. */
export function avaliarAssinatura(linhas: LinhaPg[], nome: string, chaves: string[]): { estado: Estado; detalhe: string } {
  const doNome = linhas.filter((l) => l.nome === nome)
  if (!doNome.length) return { estado: 'funcao_sumida', detalhe: `a função ${nome} não existe mais no banco` }
  const entradas = (l: LinhaPg) => l.args.filter((_, i) => !l.modos || ['i', 'b', 'v'].includes(l.modos[i]))
  const obrig = (l: LinhaPg) => entradas(l).slice(0, Math.max(0, entradas(l).length - l.comPadrao))
  const serve = doNome.filter((l) => chaves.every((k) => entradas(l).includes(k)) && obrig(l).every((k) => chaves.includes(k)))
  if (!serve.length) {
    const falhas = doNome.map((l) => ({ sobra: chaves.filter((k) => !entradas(l).includes(k)), nova: obrig(l).filter((k) => !chaves.includes(k)) }))
    const melhor = falhas.sort((a, b) => a.sobra.length + a.nova.length - (b.sobra.length + b.nova.length))[0]
    const p = [
      melhor.sobra.length ? `o app manda ${melhor.sobra.join(', ')} e a função não aceita mais` : '',
      melhor.nova.length ? `a função passou a exigir ${melhor.nova.join(', ')}, que o app não manda` : '',
    ].filter(Boolean)
    return { estado: 'assinatura_mudou', detalhe: `${nome}: ${p.join('; ')}` }
  }
  if (!serve.some((l) => l.anon)) return { estado: 'sem_grant', detalhe: `a chave do app (anon) não pode mais executar ${nome}` }
  return { estado: 'ok', detalhe: '' }
}
/** Uma assinatura por função e conjunto de argumentos, só das chamadas que funcionaram na gravação. */
export function assinaturasDoContrato(chamadas: Chamada[]): { nome: string; chaves: string[] }[] {
  const vistos = new Map<string, { nome: string; chaves: string[] }>()
  for (const c of chamadas) {
    if (c.tipo !== 'rpc' || c.status >= 400 || (c.erro && FALTANDO.includes(c.erro.codigo))) continue
    const chaves = Object.keys(c.args ?? {}).sort()
    vistos.set(`${c.nome}(${chaves.join(',')})`, { nome: c.nome, chaves })
  }
  return [...vistos.values()]
}

// ---------- diagnóstico ----------
export type Categoria = 'funcao_sumida' | 'sem_grant' | 'assinatura_mudou' | 'recusa_nova' | 'formato' | 'status' | 'sem_contrato'
export type Diagnostico = { tipo: 'ok' | 'melhorou' | 'quebrou'; categoria?: Categoria; detalhe: string }
const RECUSA = /sess[ãa]o vencida|sem permiss[ãa]o|n[ãa]o tem permiss[ãa]o|fun[çc][ãa]o n[ãa]o existe/i
const FUNCAO_SUMIDA = /could not find the function|function .* does not exist|fun[çc][ãa]o .* n[ãa]o existe/i
function textoDoErro(r: unknown): string {
  if (typeof r === 'string') return r
  if (r && typeof r === 'object') return ['message', 'error', 'erro', 'msg', 'details', 'hint'].map((k) => (r as any)[k]).filter((x) => typeof x === 'string').join(' | ')
  return ''
}
const codigoDe = (r: unknown) => (r && typeof r === 'object' ? String((r as any).code ?? '') : '')

export function diagnosticar(c: Chamada, obtido: { status: number; resposta: unknown }, difs: string[], hashObtido?: string): Diagnostico {
  if (!difs.length) {
    // O servidor recusa com status 200 e a mesma forma ({success:false, message:"Sessão vencida..."}): só o texto muda, e o hash do contrato pega isso.
    const t = textoDoErro(obtido.resposta)
    if (hashObtido && hashObtido !== c.hash && RECUSA.test(t) && !RECUSA.test(c.erro?.mensagem ?? '')) return { tipo: 'quebrou', categoria: 'recusa_nova', detalhe: `o servidor recusou: "${t.slice(0, 160)}"` }
    return { tipo: 'ok', detalhe: '' }
  }
  // A função não existia na gravação (o app tenta a nova e cai na antiga): agora existe e responde: melhora, não quebra.
  if (c.erro && FALTANDO.includes(c.erro.codigo) && obtido.status < 300) return { tipo: 'melhorou', detalhe: 'função nova passou a responder' }
  const texto = textoDoErro(obtido.resposta); const cod = codigoDe(obtido.resposta)
  const resumo = c.status === obtido.status ? `o servidor respondeu${texto ? `: "${texto.slice(0, 160)}"` : ' em outro formato'}` : `status ${c.status} -> ${obtido.status}${texto ? `: "${texto.slice(0, 160)}"` : ''}`
  if (FALTANDO.includes(cod) || FUNCAO_SUMIDA.test(texto)) return { tipo: 'quebrou', categoria: 'funcao_sumida', detalhe: resumo }
  if (cod === '42501' || /permission denied for function/i.test(texto)) return { tipo: 'quebrou', categoria: 'sem_grant', detalhe: resumo }
  if (RECUSA.test(texto) && !RECUSA.test(c.erro?.mensagem ?? '')) return { tipo: 'quebrou', categoria: 'recusa_nova', detalhe: resumo }
  if (difs.some((d) => d.startsWith('status'))) return { tipo: 'quebrou', categoria: 'status', detalhe: resumo }
  return { tipo: 'quebrou', categoria: 'formato', detalhe: difs.slice(0, 3).join('; ').slice(0, 220) }
}

/** Reservas que o app faz com OUTRA função (lib/api.ts, createOrder): reenvio sem duplicar (v3) e, se não existe, a de sempre. */
const RESERVA_COM_OUTRO_NOME: Record<string, string> = { create_order_v3: 'create_order_secure' }

/** O contrato guarda o app tentando a função nova (404 na gravação) e, em seguida, a antiga sem p_token/p_prova (caminho de reserva, ver rpcComSessao).
 *  Quando a migration faz a nova responder, o app real NÃO manda a de reserva; repeti-la seria uma chamada que o app não faria (ex.: abrir o caixa 2 vezes).
 *  Só a chamada de reserva (mesma função, ou a de RESERVA_COM_OUTRO_NOME) dentro das próximas JANELA_RESERVA chamadas do roteiro (o app lê outras coisas no meio),
 *  sem nenhum argumento que a nova não mandava e com o mesmo valor nos que as duas mandam. */
export const JANELA_RESERVA = 12
export function fallbackSuperado(anterior: Chamada, c: Chamada): boolean {
  if (anterior.tipo !== 'rpc' || c.tipo !== 'rpc' || c.i <= anterior.i || c.i > anterior.i + JANELA_RESERVA) return false
  if (c.nome !== anterior.nome && RESERVA_COM_OUTRO_NOME[anterior.nome] !== c.nome) return false
  if (!anterior.erro || !FALTANDO.includes(anterior.erro.codigo)) return false
  const nova = new Set(Object.keys(anterior.args ?? {}))
  return Object.entries(c.args ?? {}).every(([k, v]) => nova.has(k) && JSON.stringify((anterior.args ?? {})[k]) === JSON.stringify(v))
}

/** Simula um aparelho que ainda está no app ANTERIOR (sem p_token/p_prova): ele nunca faz a tentativa nova que o contrato gravou como 404
 *  (quando existe a chamada de reserva logo depois); faz só a reserva, sem token. */
export function tentativaDeAppNovo(todas: Chamada[], c: Chamada): boolean {
  return todas.some((d) => fallbackSuperado(c, d))
}

// ---------- instantâneo do banco de prova ----------
/** Registro gravado junto do instantâneo por `e2e/contrato/banco.sh refazer` (comentário do banco ntb_vendas_contrato_base). */
export type Instantaneo = { origem: string; backup_nome: string; backup_data: string; backup_bytes?: number; backup_sha256?: string; criado_em?: string }
export const MAX_HORAS_INSTANTANEO = 24
const FUSO = 'America/Sao_Paulo'
const dataCurta = (iso: string) => new Intl.DateTimeFormat('pt-BR', { timeZone: FUSO, day: '2-digit', month: '2-digit' }).format(new Date(iso))
const dataHora = (iso: string) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('pt-BR', { timeZone: FUSO, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(iso)).map((x) => [x.type, x.value]))
  return `${p.day}/${p.month}/${p.year} ${p.hour}:${p.minute}`
}
/** Lista de problemas (vazia = vale). O portão só prova contra o backup noturno DA PRODUÇÃO, de no máximo 24 h; foto velha ou simulada não prova nada. */
export function validarInstantaneo(i: Partial<Instantaneo> | null | undefined, agora: Date = new Date(), maxHoras = MAX_HORAS_INSTANTANEO): string[] {
  if (!i || typeof i !== 'object') return ['o banco de prova não tem registro de origem (sem registro de origem não dá para saber se é a produção). Refaça com e2e/contrato/banco.sh refazer']
  const p: string[] = []
  if (i.origem !== 'produção') p.push(`a origem do banco de prova é ${JSON.stringify(i.origem ?? null)}, não a produção. Refaça com e2e/contrato/banco.sh refazer`)
  if (!String(i.backup_nome ?? '').trim()) p.push('o registro do banco de prova não diz o backup_nome')
  const t = Date.parse(String(i.backup_data ?? ''))
  if (!Number.isFinite(t)) p.push('backup_data ausente ou ilegível no registro do banco de prova')
  else {
    const horas = (agora.getTime() - t) / 3600e3
    if (horas < -0.1) p.push(`backup_data no futuro (${i.backup_data})`)
    else if (horas > maxHoras) p.push(`banco de prova velho: o backup é de ${dataHora(new Date(t).toISOString())}, há ${Math.floor(horas)} h (máximo ${maxHoras} h). Refaça com e2e/contrato/banco.sh refazer`)
  }
  return p
}
export const descreverInstantaneo = (i: Instantaneo) => `backup noturno da ${i.origem} ${i.backup_nome} (feito em ${dataHora(i.backup_data)})`

/** Lojas e computadores que rodam a versão: é quem segura a publicação quando ela reprova. */
export function quemSegura(v: VersaoEmLoja): string[] {
  const por = new Map((v.onde ?? []).map((o) => [o.loja, o]))
  return v.lojas.map((loja) => {
    const o = por.get(loja)
    return `${loja} ${v.versao}${o?.maquinas?.length ? ` (${o.maquinas.join(', ')})` : ''}${o?.visto ? ` visto em ${dataCurta(o.visto)}` : ''}`
  })
}

// ---------- relatório ----------
const FLUXOS: [RegExp, string][] = [
  [/^create_order_/, 'Lançar pedido (garçom, balcão, QR, modo Aberto)'],
  [/^open_cash_shift/, 'Abrir caixa'], [/^close_cash_shift/, 'Fechar caixa'], [/^register_cash_movement/, 'Sangria e suprimento do caixa'],
  [/^toggle_service_fee/, 'Taxa de serviço'], [/^move_table/, 'Trocar mesa'], [/^transfer_items/, 'Trocar mesa (transferir itens)'],
  [/^cancelar_itens|^cancel_order_item/, 'Cancelar item'], [/^close_table_orders/, 'Fechar conta'], [/^finalize_table/, 'Fechar mesa'],
  [/^set_product_sold_out/, 'Esgotar produto'], [/^authenticate_/, 'Entrar (login)'], [/^verify_store_staff_password/, 'Conferir senha (modo Aberto)'],
  [/^open_table_session|^open_table_manually/, 'Abrir mesa'], [/^send_order_to_kitchen/, 'Enviar à cozinha'], [/^separar_parte_da_conta/, 'Dividir a conta'],
]
export const rotuloDoFluxo = (nome: string) => FLUXOS.find(([re]) => re.test(nome))?.[1] ?? nome
const TITULO: Record<Categoria, string> = {
  funcao_sumida: 'a função ou o argumento sumiu', sem_grant: 'a chave do app perdeu a permissão', assinatura_mudou: 'a assinatura da função mudou',
  recusa_nova: 'o servidor passou a recusar ("Sessão vencida", "sem permissão" ou "função não existe")', formato: 'a resposta mudou de formato',
  status: 'a resposta mudou de status', sem_contrato: 'sem contrato gravado dessa versão (não dá para provar)',
}
export type Modo = 'nova' | 'antiga' | 'volta' | 'catalogo' | 'app_antigo'
export type Achado = { versao: VersaoEmLoja; roteiro: string; i: number; nome: string; modo: Modo; categoria: Categoria; detalhe: string }
export type Contexto = { migration: string; versoes: VersaoEmLoja[]; chamadas: number; comSessaoAntiga: number; melhoras: number; voltaTestada: boolean; instantaneo?: Instantaneo; jaExistentes?: JaExistente[]; baseComparada?: boolean; timeoutsRepetidos?: number }
const nomeVersao = (v: VersaoEmLoja) => `${v.plataforma === 'windows' ? 'Windows' : 'Android'} ${v.versao}${v.lojas.length ? ` (${v.lojas.join(', ')})` : ''}`

export type Segura = { plataforma: Plataforma; versao: string; lojas: string[] }
export function montarRelatorio(achados: Achado[], ctx: Contexto): { passou: boolean; texto: string; seguram: Segura[] } {
  const L: string[] = []
  L.push(`PORTÃO DE MIGRATION: ${ctx.migration}`)
  L.push(`Versões conferidas: ${ctx.versoes.length ? ctx.versoes.map(nomeVersao).join('; ') : '(nenhuma)'}`)
  if (ctx.instantaneo) L.push(`Banco de prova: ${descreverInstantaneo(ctx.instantaneo)}.`)
  L.push(`Provas: ${ctx.chamadas} chamadas repetidas contra o banco com a migration, ${ctx.comSessaoAntiga} chamadas com sessão aberta antes da migration${ctx.voltaTestada ? ', e de novo depois do plano de volta' : ''}.`)
  if (ctx.baseComparada) L.push(`Base comparada: as mesmas chamadas rodaram no mesmo banco SEM a migration; só conta o que a migration PIORA.${ctx.timeoutsRepetidos ? ` ${ctx.timeoutsRepetidos} chamada(s) deram tempo esgotado e foram repetidas (até ${MAX_TENTATIVAS}x).` : ''}`)
  const ja = ctx.jaExistentes ?? []
  if (ja.length) L.push(...textoJaExistentes(ja))
  if (!achados.length) {
    L.push('', `PASSOU: nenhuma diferença causada pela migration. O app que está na loja continua fazendo tudo igual${ctx.melhoras ? ` (${ctx.melhoras} chamada(s) que antes falhavam por função inexistente agora respondem)` : ''}${ja.length ? `; ${ja.length} diferença(s) já existiam sem a migration` : ''}.`)
    return { passou: true, texto: L.join('\n') + '\n', seguram: [] }
  }
  L.push('', 'REPROVOU: esta migration quebra o app que está na loja. NÃO publicar.')
  const porVersao = new Map<string, Achado[]>()
  for (const a of achados) { const k = nomeVersao(a.versao); porVersao.set(k, [...(porVersao.get(k) ?? []), a]) }
  for (const [versao, lista] of porVersao) {
    L.push('', `${versao}:`)
    const quem = quemSegura(lista[0].versao)
    L.push(`  Quem segura a publicação: ${quem.length ? quem.join('; ') : 'nenhuma loja registrada rodando esta versão (versão mais nova publicada ou lista manual)'}`)
    const grupos = new Map<string, Achado[]>()
    for (const a of lista) { const k = `${a.categoria}|${a.categoria === 'sem_contrato' ? '' : rotuloDoFluxo(a.nome)}|${a.nome}`; grupos.set(k, [...(grupos.get(k) ?? []), a]) }
    for (const g of grupos.values()) {
      const a0 = g[0]
      if (a0.categoria === 'sem_contrato') { L.push(`  - ${TITULO.sem_contrato}: ${a0.detalhe}`); continue }
      const antigas = g.filter((x) => x.modo === 'antiga').length
      L.push(`  - ${rotuloDoFluxo(a0.nome)} (${a0.nome}): ${TITULO[a0.categoria]}: ${g.length} ${g.length === 1 ? 'chamada' : 'chamadas'}${antigas ? `, ${antigas} com sessão aberta antes da migration` : ''}`)
      const ex = g.find((x) => x.modo === 'antiga') ?? g[0]
      L.push(`      ex.: chamada #${ex.i} do roteiro ${ex.roteiro}${ex.modo === 'antiga' ? ' (sessão aberta antes da migration)' : ex.modo === 'volta' ? ' (depois do plano de volta)' : ex.modo === 'app_antigo' ? ' (aparelho ainda no app anterior, sem token)' : ''}: ${ex.detalhe}`)
    }
  }
  L.push('', `Total: ${achados.length} diferença(s). Corrija a migration (mantenha a função antiga e seus argumentos até a última loja atualizar) e rode o portão de novo.`)
  const vistas = new Map<string, VersaoEmLoja>()
  for (const a of achados) vistas.set(`${a.versao.plataforma}|${a.versao.versao}`, a.versao)
  return { passou: false, texto: L.join('\n') + '\n', seguram: [...vistas.values()].map((v) => ({ plataforma: v.plataforma, versao: v.versao, lojas: quemSegura(v) })) }
}

// ---------- migration e volta ----------
export const numeroDaMigration = (arquivo: string): string | null => path.basename(arquivo).match(/^(\d+)_/)?.[1] ?? null
/** O plano de volta fica comentado no fim da migration, depois da linha "PLANO DE VOLTA": tira o "-- " de cada linha. */
export function extrairPlanoDeVolta(sql: string): string | null {
  const linhas = sql.split('\n'); const ini = linhas.findIndex((l) => /PLANO DE VOLTA/i.test(l) && l.startsWith('--'))
  if (ini < 0) return null
  const corpo = linhas.slice(ini + 1).filter((l) => l.startsWith('-- ')).map((l) => l.slice(3))
  const txt = corpo.join('\n')
  return /(^|\n)begin;/i.test(txt) ? txt + '\n' : null
}

// ---------- comparação com a base (mesmo instantâneo, sem a migration) ----------
// O contrato foi gravado contra outro estado de dados: o banco real tem dados que mudam a forma de algumas respostas (item de balcão antigo, histórico grande
// que estoura o tempo). Isso aparece IGUAL com e sem a migration. O portão roda a repetição duas vezes sobre o MESMO instantâneo e só reprova o que a migration PIORA.
// A base NUNCA relaxa o comparador de forma: a chamada continua "quebrada" contra o contrato; só deixa de reprovar se for idêntica à da base.
export const MAX_TENTATIVAS = 3
/** Uma chamada repetida, resumida para comparar com a mesma chamada do outro lado (base x migration). */
export type RegistroChamada = {
  i: number; nome: string; status: number; formaJson: string; codigo: string; quebrou: boolean; categoria?: Categoria; detalhe: string; timeout: boolean; tentativas: number; msg: string
}
export type Veredito = 'ok' | 'ja_existente' | 'piorou'
export type JaExistente = { versao: VersaoEmLoja; roteiro: string; i: number; nome: string; modo: Modo; categoria: Categoria; detalhe: string }

/** Tempo esgotado ou intermitência de rede/banco: não é resposta do app, é a cópia local sem fôlego. Só estes casos são repetidos. */
export function ehTimeout(status: number, resposta: unknown): boolean {
  const o = resposta && typeof resposta === 'object' ? (resposta as any) : null
  const texto = o ? [o.message, o.details, o.hint].filter((x) => typeof x === 'string').join(' | ') : typeof resposta === 'string' ? resposta : ''
  if (o && o.code === 'rede') return true
  if (o && String(o.code) === '57014') return true
  if (status === 504 || status === 408) return true
  return status >= 500 && /statement timeout|canceling statement|timeout|timed out/i.test(texto)
}
/** Texto do erro sem o que muda a cada chamada (ids, números, datas): serve para dizer se é a MESMA falha, não só o mesmo status. */
export function mensagemNormalizada(resposta: unknown): string {
  const o = resposta && typeof resposta === 'object' ? (resposta as any) : null
  const partes = o ? [o.message, o.details, o.hint, o.error, o.code, o.success === false ? 'success:false' : ''] : [typeof resposta === 'string' ? resposta : '']
  return partes.filter((x) => typeof x === 'string' && x).join(' | ').toLowerCase()
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '#').replace(/\d+/g, '#').replace(/\s+/g, ' ').slice(0, 400)
}
export function registroDe(r: { i: number; nome: string; status: number; resposta: unknown; diag: Diagnostico; tentativas?: number }): RegistroChamada {
  const o = r.resposta && typeof r.resposta === 'object' ? (r.resposta as any) : null
  return {
    i: r.i, nome: r.nome, status: r.status, formaJson: JSON.stringify(forma(r.resposta)), codigo: o && o.code !== undefined ? String(o.code) : '',
    quebrou: r.diag.tipo === 'quebrou', categoria: r.diag.categoria, detalhe: r.diag.detalhe, timeout: ehTimeout(r.status, r.resposta), tentativas: r.tentativas ?? 1, msg: mensagemNormalizada(r.resposta),
  }
}
/** Mesma falha, do mesmo jeito: status, código do erro, categoria e forma normalizada IDÊNTICOS. Qualquer mudança é piora. */
const mesmaFalha = (a: RegistroChamada, b: RegistroChamada) =>
  a.status === b.status && a.codigo === b.codigo && a.categoria === b.categoria && a.formaJson === b.formaJson && a.timeout === b.timeout && a.msg === b.msg

/** Decide uma chamada da migration contra a MESMA chamada da base. `piorou` reprova; `ja_existente` só entra no relatório. */
export function compararComBase(base: RegistroChamada | undefined, atual: RegistroChamada): { veredito: Veredito; motivo: string } {
  if (!atual.quebrou) return { veredito: 'ok', motivo: '' }
  if (!base) return { veredito: 'piorou', motivo: 'a chamada não existe no resultado da base (não dá para dizer que já falhava sem a migration)' }
  if (!base.quebrou) {
    const t = atual.timeout ? ` (tempo esgotado em ${atual.tentativas} tentativa(s) com a migration; sem ela respondeu normalmente)` : ''
    return { veredito: 'piorou', motivo: `passava sem a migration e falha com ela${t}` }
  }
  // função sumida / sem grant NUNCA é "já existente": é exatamente o que derruba o app em loja, mesmo que a base (restore incompleto) também esteja assim
  if (atual.categoria === 'funcao_sumida' || atual.categoria === 'sem_grant') return { veredito: 'piorou', motivo: `${atual.categoria === 'sem_grant' ? 'sem permissão (grant)' : 'função sumida'}: não vale como "já existente" (a base também falha; confira se o banco de prova foi restaurado sem erro)` }
  if (mesmaFalha(base, atual)) return { veredito: 'ja_existente', motivo: atual.timeout ? `tempo esgotado igual nos dois lados (${base.tentativas}/${atual.tentativas} tentativas)` : 'resposta idêntica com e sem a migration' }
  return { veredito: 'piorou', motivo: `já falhava sem a migration, mas de outro jeito (base: status ${base.status}${base.codigo ? ` ${base.codigo}` : ''}; com a migration: status ${atual.status}${atual.codigo ? ` ${atual.codigo}` : ''}${atual.timeout && !base.timeout ? `, tempo esgotado em ${atual.tentativas} tentativa(s)` : ''})` }
}
/** O plano de volta devolve o app ao estado da base: a volta compara com a base de sessão nova. */
export const modoDaBase = (m: Modo): Modo => (m === 'volta' ? 'nova' : m)
export const chaveDaChamada = (v: VersaoEmLoja, roteiro: string, modo: Modo, i: number) => `${modo}|${v.plataforma}${v.versao}|${roteiro}|${i}`

/** Resumo curto, agrupado por chamada e categoria, com contagem (o relatório não lista cada ocorrência). */
export function textoJaExistentes(ja: JaExistente[]): string[] {
  const g = new Map<string, JaExistente[]>()
  for (const x of ja) { const k = `${x.nome}|${x.categoria}`; g.set(k, [...(g.get(k) ?? []), x]) }
  const L = [`Já existentes sem a migration (não reprovam; ${ja.length} no total em ${g.size} chamada(s) diferente(s)):`]
  for (const lista of [...g.values()].sort((a, b) => b.length - a.length).slice(0, 12)) {
    const x = lista[0]
    L.push(`  - ${x.nome} (${TITULO[x.categoria]}): ${lista.length}x, ex.: ${x.versao.plataforma} ${x.versao.versao} roteiro ${x.roteiro} #${x.i}: ${x.detalhe.slice(0, 120)}`)
  }
  if (g.size > 12) L.push(`  ... e mais ${g.size - 12} chamada(s)`)
  return L
}
