// Ponto único de entrada da trava do robô do Vendas: TODO robô chama verificarTravaLocal antes de qualquer ação.
// Confere, nesta ordem: URL base local (3108), .env.local (Supabase local + as duas travas) e variáveis exportadas no shell.
import fs from 'node:fs'
import path from 'node:path'
import { validarUrlBase, validarAmbienteLocal, validarAmbienteShell, instalarBloqueioRede, type ContextoNavegador } from './trava-url.ts'
import { URL_VENDAS_PADRAO, ORIGEM_API_LOCAL, lerEnvLocal } from './base.ts'

export type OpcoesTrava = { urlBase?: string; env?: Record<string, string | undefined> }
export type ResultadoTrava = { ok: true; origem: string; envTexto: string } | { ok: false; motivo: string }

export function verificarTravaLocal(raiz: string, op: OpcoesTrava = {}): ResultadoTrava {
  const v = validarUrlBase(op.urlBase ?? process.env.ROBO_URL_BASE ?? URL_VENDAS_PADRAO)
  if (!v.ok) return v
  const envTexto = lerEnvLocal(raiz)
  if (envTexto === null) return { ok: false, motivo: '.env.local da cópia local não existe (rode scripts/local/local.sh subir)' }
  const va = validarAmbienteLocal(envTexto)
  if (!va.ok) return va
  const vs = validarAmbienteShell(op.env ?? process.env, envTexto)
  if (!vs.ok) return vs
  return { ok: true, origem: v.origem, envTexto }
}

/** Instala o bloqueio de rede no contexto do navegador e, ao final da rodada, grava a lista em .local-data/robo/<rodada>/externos-bloqueados.txt. */
export async function protegerNavegador(ctx: ContextoNavegador, raiz: string, rodada: string, origemApp: string) {
  const b = await instalarBloqueioRede(ctx, origemApp, ORIGEM_API_LOCAL)
  return {
    total: b.total,
    lista: b.lista,
    salvar: (rotulo = 'rodada') => {
      const dir = path.join(raiz, '.local-data', 'robo', rodada)
      fs.mkdirSync(dir, { recursive: true })
      fs.appendFileSync(path.join(dir, 'externos-bloqueados.txt'), `${rotulo}: ${b.lista().join(' ') || '(nenhum)'}\n`)
    },
  }
}
