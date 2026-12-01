// Plano de visitas do robô do Vendas (puro, sem navegador nem rede): quais telas cada cargo deve ver, em cada loja e tamanho,
// e o que se espera de cada uma (abre, trancada com cadeado, ou ausente do menu). Tudo sai do código do app
// (lib/adminNav.ts AREAS, lib/storeModules.ts, lib/rolePermissions.ts); nada é escrito à mão aqui além dos rótulos.
import { AREAS, abasBloqueadas, type AbaId, type NavCtx } from '../../lib/adminNav'
import { resolveStoreModules, computeAccessibleTabIds, hasTabPermission, TAB_MODULE_KEY, TAB_IDS } from '../../lib/storeModules'
import { roleCan, roleCanOr } from '../../lib/rolePermissions'

export type Cargo = 'dono' | 'gerente' | 'caixa' | 'garcom' | 'master' | 'cliente'
export type Tamanho = 'pc' | 'celular'
export const TAMANHOS: Record<Tamanho, { width: number; height: number }> = { pc: { width: 1366, height: 768 }, celular: { width: 390, height: 844 } }
export type Esperado = 'abre' | 'trancada' | 'ausente'
export type AreaVisita = 'operacao' | 'administracao' | 'master' | 'cardapio'

export type UsuarioPlano = { role: string; permissions?: Record<string, any> }
export type LojaPlano = { config?: any }
export type EntradaLogin = { cargo: Cargo; loja: string; user: UsuarioPlano; store: LojaPlano }

export type Visita = {
  id: string
  loja: string
  cargo: Cargo
  tamanho: Tamanho
  area: AreaVisita
  chave: string
  rotulo: string
  esperado: Esperado
}

// Telas de operação do menu lateral. Cozinha e Bar entram juntas como "Produção/KDS": a tela real vira "Produção" (abas por local),
// "Cozinha (KDS)" ou "Bar (KDS)" conforme os locais da loja; o robô visita a que existir e conta uma visita.
export const OPERACAO: { chave: string; rotulo: string; abas: string[] }[] = [
  { chave: 'caixa', rotulo: 'Caixa', abas: ['caixa'] },
  { chave: 'tables', rotulo: 'Gestão de Mesas', abas: ['tables'] },
  { chave: 'counter', rotulo: 'Balcão', abas: ['counter'] },
  { chave: 'kds', rotulo: 'Produção (KDS)', abas: ['kitchen', 'bar'] },
  { chave: 'menu', rotulo: 'Cardápio', abas: ['menu'] },
  { chave: 'admin', rotulo: 'Administração', abas: ['admin'] },
]
// Título que a tela mostra quando a área ABRE de verdade (StoreLayout.title). Serve para provar que uma área trancada não abriu.
export const TITULO_DA_TELA: Record<string, RegExp> = {
  caixa: /^Caixa$/,
  tables: /^Mesas & Comandas$/,
  counter: /^Pedidos Balcão$/,
  kds: /^(Produção|Monitor de Cozinha \(KDS\)|Monitor do Bar \(KDS\))/,
  menu: /^Gestão de Cardápio$/,
  admin: /^Administração$/,
}
// Garante que ninguém acrescente uma aba ao app sem entrar no plano.
const COBERTAS = new Set(OPERACAO.flatMap((o) => o.abas))
export const ABAS_FORA_DO_PLANO = TAB_IDS.filter((t) => !COBERTAS.has(t))

function acessiveis(user: UsuarioPlano, store: LojaPlano) {
  const modulos = resolveStoreModules(store)
  const ids = computeAccessibleTabIds(modulos, (t) => hasTabPermission(user, t, store))
  return { modulos, ids }
}

export function operacaoEsperada(user: UsuarioPlano, store: LojaPlano): { chave: string; rotulo: string; esperado: Esperado }[] {
  const { modulos, ids } = acessiveis(user, store)
  return OPERACAO.map((o) => {
    const abre = o.abas.some((a) => ids.has(a))
    const moduloLigado = o.abas.some((a) => !TAB_MODULE_KEY[a] || modulos[TAB_MODULE_KEY[a]])
    return { chave: o.chave, rotulo: o.rotulo, esperado: abre ? 'abre' : moduloLigado ? 'trancada' : 'ausente' }
  })
}

// Mesmo contexto que StoreAdminView monta para o menu da Administração.
export function contextoAdmin(user: UsuarioPlano, store: LojaPlano): NavCtx {
  const u = user as any
  return {
    user: { role: user.role },
    podeVerExcecoes: roleCan(u, store, 'ver_excecoes'),
    can: (acao) =>
      acao === 'editar_cardapio' ? roleCan(u, store, 'editar_cardapio')
      : acao === 'editar_precos_horario' ? roleCanOr(u, store, 'editar_precos_horario', true)
      : user.role === 'owner' || user.role === 'universal' || user.role === 'manager',
  }
}

export type AbaEsperada = { aba: AbaId; rotulo: string; areaId: string; areaRotulo: string; esperado: 'abre' | 'trancada' }

export function adminEsperado(user: UsuarioPlano, store: LojaPlano): AbaEsperada[] {
  const { ids } = acessiveis(user, store)
  if (!ids.has('admin')) return [] // sem a Administração não há abas a visitar: a própria Administração aparece trancada
  const bloqueadas = abasBloqueadas(contextoAdmin(user, store))
  return AREAS.flatMap((a) => a.abas.map((b): AbaEsperada => ({ aba: b.id, rotulo: b.label, areaId: a.id, areaRotulo: a.label, esperado: bloqueadas.has(b.id) ? 'trancada' : 'abre' })))
}

export type EntradaPlano = { logins: EntradaLogin[]; lojasCardapio: string[]; master: boolean; tamanhos?: Tamanho[] }

export function planejar(e: EntradaPlano): Visita[] {
  const tamanhos = e.tamanhos ?? (Object.keys(TAMANHOS) as Tamanho[])
  const out: Visita[] = []
  const add = (v: Omit<Visita, 'id'>) => out.push({ ...v, id: [v.loja, v.cargo, v.tamanho, v.area, v.chave].join('|') })
  for (const lg of e.logins) for (const tamanho of tamanhos) {
    for (const o of operacaoEsperada(lg.user, lg.store)) add({ loja: lg.loja, cargo: lg.cargo, tamanho, area: 'operacao', chave: o.chave, rotulo: o.rotulo, esperado: o.esperado })
    for (const a of adminEsperado(lg.user, lg.store)) add({ loja: lg.loja, cargo: lg.cargo, tamanho, area: 'administracao', chave: a.aba, rotulo: `${a.areaRotulo} › ${a.rotulo}`, esperado: a.esperado })
  }
  if (e.master) for (const tamanho of tamanhos) add({ loja: '(todas)', cargo: 'master', tamanho, area: 'master', chave: 'painel', rotulo: 'Painel Master (lista de lojas)', esperado: 'abre' })
  for (const loja of e.lojasCardapio) for (const tamanho of tamanhos) add({ loja, cargo: 'cliente', tamanho, area: 'cardapio', chave: 'cardapio', rotulo: 'Cardápio do cliente (/c/slug)', esperado: 'abre' })
  return out
}

export function contarVisitas(v: Visita[]): { total: number; porArea: Record<AreaVisita, number> } {
  const porArea: Record<AreaVisita, number> = { operacao: 0, administracao: 0, master: 0, cardapio: 0 }
  for (const x of v) porArea[x.area]++
  return { total: v.length, porArea }
}
