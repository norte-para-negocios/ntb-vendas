// Endereço público oficial do cardápio e dos convites (01/12/2026, pedido do Joaquim).
// Dentro dos apps (Windows: app://bundle; Android: http://localhost) o link sai sempre no site oficial, nunca no
// endereço da API (apiBaseUrl = testvendase). No navegador em https (fora de localhost) vale o próprio endereço.
export const SITE_PUBLICO = 'https://nortevendas.norteparanegocios.com.br';

export function basePublica(loc?: { protocol: string; hostname: string; origin: string } | null): string {
  const l = loc === undefined ? (typeof window !== 'undefined' ? window.location : null) : loc;
  return l && l.protocol === 'https:' && !/localhost|127\.0\.0\.1/.test(l.hostname) ? l.origin : SITE_PUBLICO;
}

export const linkDoCardapio = (slug: string, loc?: { protocol: string; hostname: string; origin: string } | null) => `${basePublica(loc)}/c/${slug}`;
