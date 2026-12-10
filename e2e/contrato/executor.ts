// Executor de chamadas do contrato contra a API da CÓPIA LOCAL (127.0.0.1:54431): o mesmo ofício do repetir.mts, mas como função, em fatias [de, ate)
// e devolvendo o diagnóstico de cada chamada. Só chave anon (é a que o app usa). Nunca fala com outro endereço.
import { comparar, hashValor, resolverArgs, type Chamada } from './contrato.ts'
import { diagnosticar, fallbackSuperado, tentativaDeAppNovo, ehTimeout, JANELA_RESERVA, MAX_TENTATIVAS, type Diagnostico } from './portao.ts'
import { ORIGEM_API_LOCAL } from '../robo/base.ts'

export type Ambiente = { anon: string; marcaParaValor: Record<string, string>; estrito?: boolean; chavesNovas?: boolean; appAntigo?: boolean /* aparelho no app anterior: só faz as chamadas de reserva, sem token */ }
/** `tentativas`: quantas vezes a chamada foi feita (tempo esgotado/intermitência é repetido até MAX_TENTATIVAS vezes; resposta normal conta 1). */
export type Resultado = { i: number; nome: string; status: number; resposta: unknown; difs: string[]; diag: Diagnostico; tentativas: number }

function urlDe(c: Chamada, respostas: unknown[], rev: Record<string, string>): string {
  const base = `${ORIGEM_API_LOCAL}/rest/v1/${c.tipo === 'rpc' ? 'rpc/' : ''}${c.nome}`
  if (!c.query?.length) return base
  const u = new URL(base)
  for (const [k, v] of c.query) u.searchParams.append(k, String(resolverArgs(v, respostas, rev)))
  return u.toString()
}

/** Repete as chamadas de índice [de, ate) do roteiro. `respostas` é compartilhada entre fatias (uma chamada pode usar a resposta de outra anterior). */
export async function executar(chamadas: Chamada[], de: number, ate: number, respostas: unknown[], amb: Ambiente): Promise<Resultado[]> {
  const out: Resultado[] = []
  let melhorou: Chamada | null = null // a chamada nova que agora responde: a de reserva logo depois não seria feita pelo app
  for (const c of chamadas.slice(de, ate)) {
    if (amb.appAntigo && tentativaDeAppNovo(chamadas, c)) { respostas[c.i] = undefined; continue }
    if (!amb.appAntigo && melhorou && fallbackSuperado(melhorou, c)) { respostas[c.i] = respostas[melhorou.i]; melhorou = null; continue }
    if (melhorou && c.i > melhorou.i + JANELA_RESERVA) melhorou = null
    if (!c.repetir || c.auth !== 'anon') { respostas[c.i] = undefined; continue }
    const headers: Record<string, string> = { apikey: amb.anon, Authorization: `Bearer ${amb.anon}`, ...c.cabecalhos }
    const init: RequestInit = { method: c.metodo, headers }
    const corpo = c.tipo === 'rpc' ? resolverArgs(c.args, respostas, amb.marcaParaValor) : c.corpo !== undefined ? resolverArgs(c.corpo, respostas, amb.marcaParaValor) : undefined
    if (corpo !== undefined && c.metodo !== 'GET' && c.metodo !== 'HEAD') { headers['content-type'] ??= 'application/json'; init.body = JSON.stringify(corpo) }
    let status = 0; let resposta: unknown = null; let tentativas = 0
    do {
      tentativas++; status = 0; resposta = null
      try {
        const resp = await fetch(urlDe(c, respostas, amb.marcaParaValor), init); status = resp.status
        const t = await resp.text(); try { resposta = t ? JSON.parse(t) : null } catch { resposta = t.length > 200 ? '<texto>' : t }
      } catch (e) { resposta = { code: 'rede', message: String(e) } }
    } while (ehTimeout(status, resposta) && tentativas < MAX_TENTATIVAS) // tempo esgotado na cópia local é intermitente: só vale como resultado depois de repetir
    respostas[c.i] = resposta
    const difs = comparar(c, { status, resposta }, { estrito: amb.estrito, chavesNovas: amb.chavesNovas })
    const diag = diagnosticar(c, { status, resposta }, difs, hashValor(resposta))
    if (diag.tipo === 'melhorou') melhorou = c
    out.push({ i: c.i, nome: c.nome, status, resposta, difs, diag, tentativas })
  }
  return out
}
