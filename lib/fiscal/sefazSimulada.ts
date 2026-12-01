// Ponte para o simulador local de SEFAZ (ticket 21). Só vale com a cópia local (as duas travas do ticket 14) E NTB_SEFAZ_SIMULADO
// igual a http://127.0.0.1:3109 (lib/bloqueioAmbiente.ts: sefazSimulada). Fora disso (produção) nada daqui é usado.
// O simulador (e2e/robo/sefaz-simulada.ts) roda só em 127.0.0.1, é HTTP puro (sem mTLS) e nunca fala com a internet.
import fs from 'node:fs';
import path from 'node:path';
import { sefazSimulada, URL_SEFAZ_SIMULADA, type Env } from '@/lib/bloqueioAmbiente';

export type ServicoSefaz = 'autorizacao' | 'consulta' | 'evento';

/** URL do simulador para o serviço, ou null se o simulador não está ligado (aí vale o caminho de sempre: bloqueio/SEFAZ). */
export function urlSefazSimulada(servico: ServicoSefaz, env: Env = process.env): string | null {
  if (!sefazSimulada(env)) return null;
  return `${URL_SEFAZ_SIMULADA}/ws/${servico}`;
}

/** POST SOAP por http (sem TLS) ao simulador. Só aceita o host/porta do simulador local. */
export async function postarSoapSimulado(url: string, soapBody: string, action: string, timeoutMs: number, msgTimeout: string): Promise<{ httpStatus: number; corpo: string }> {
  if (!url.startsWith(`${URL_SEFAZ_SIMULADA}/`)) throw new Error('Simulador de SEFAZ: destino recusado (só http://127.0.0.1:3109).');
  const http = await import('node:http');
  const u = new URL(url);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: u.hostname, port: u.port, path: u.pathname, method: 'POST',
        headers: { 'Content-Type': `application/soap+xml; charset=utf-8; action="${action}"`, 'Content-Length': Buffer.byteLength(soapBody) },
        timeout: timeoutMs,
      },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => resolve({ httpStatus: res.statusCode ?? 0, corpo: data }));
      },
    );
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error(msgTimeout)); });
    req.write(soapBody);
    req.end();
  });
}

/**
 * Certificado DESCARTÁVEL do simulador: a cópia local não tem Storage, então com o simulador ligado o .pfx vem de um arquivo
 * dentro de `.local-data/sefaz-sim/` (gerado pelo robô, autoassinado, CN "NTB SEFAZ SIMULADA"). Qualquer outro caminho é recusado:
 * nunca se lê um .pfx real. Devolve null se o simulador não está ligado ou NTB_SEFAZ_SIMULADO_PFX não foi definido.
 */
export function pfxDoSimulador(env: Env = process.env, raiz: string = process.cwd()): Buffer | null {
  if (!sefazSimulada(env) || !env.NTB_SEFAZ_SIMULADO_PFX) return null;
  const permitido = path.join(raiz, '.local-data', 'sefaz-sim') + path.sep;
  const arq = path.resolve(env.NTB_SEFAZ_SIMULADO_PFX);
  const recusa = () => new Error('Simulador de SEFAZ: o .pfx precisa estar em .local-data/sefaz-sim/ (certificado real é recusado).');
  if (!arq.startsWith(permitido) || !arq.endsWith('.pfx')) throw recusa();
  // Symlink dentro da pasta apontando para fora (ex.: documentos/certificados/*.pfx) não vale: compara os caminhos REAIS.
  let real: string, pastaReal: string;
  try { real = fs.realpathSync(arq); pastaReal = path.join(fs.realpathSync(path.join(raiz, '.local-data')), 'sefaz-sim') + path.sep; }
  catch { throw new Error('Simulador de SEFAZ: o .pfx do simulador não existe em .local-data/sefaz-sim/ (rode o robô robo:erp para gerar).'); }
  if (!real.startsWith(pastaReal) || !real.endsWith('.pfx')) throw recusa();
  return fs.readFileSync(real);
}
