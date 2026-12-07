// Peças puras do contrato do Android (sem rede, sem navegador): endereço -> arquivo do bundle, troca do endereço de produção,
// trava da impressora de rede e o "jeito de tablet" do navegador. Usadas por android-servidor.mts e android-preload.mts.
export const HOST_PRODUCAO = 'https://testvendase.norteparanegocios.com.br'

/** Arquivo do bundle (relativo à pasta `out`) que atende o endereço; null se tentar sair da pasta. */
export function arquivoDoEndereco(endereco: string): string | null {
  let p = endereco.split('?')[0].split('#')[0]
  try { p = decodeURIComponent(p) } catch { return null }
  if (p.split('/').some((s) => s === '..')) return null
  p = p.replace(/^\/+/, '')
  if (p === '' || p.endsWith('/')) return `${p}index.html`
  const ultimo = p.split('/').pop()!
  return ultimo.includes('.') ? p : `${p}/index.html`
}

/** Única alteração no bundle: o endereço do servidor de produção (apiBaseUrl) passa a ser o local. */
export const trocarHostProducao = (texto: string, origemLocal: string) => texto.split(HOST_PRODUCAO).join(origemLocal)

/** A "impressora de rede" do teste só aceita conexão em loopback: nunca chega a uma impressora real. */
export const tcpPermitido = (ip: string) => ip === '127.0.0.1'

const UA_TABLET = 'Mozilla/5.0 (Linux; Android 13; Lenovo TB-X606F Build/TP1A.220624.014; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/124.0.0.0 Safari/537.36'
export function opcoesDoContextoAndroid<T extends Record<string, unknown>>(o: T): T & { userAgent: string; hasTouch: boolean } {
  return { ...o, userAgent: UA_TABLET, hasTouch: true }
}
