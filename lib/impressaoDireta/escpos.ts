// Bytes que vão para a impressora térmica de rede (porta 9100), iguais aos do app do Windows
// (desktop/electron/print-engine.js `toEscPos`/`comMargem`). Usado pelo app do Android, que imprime direto (01/12/2026).
// Teste: scripts/testes/impressaoDiretaAparelho.test.ts compara byte a byte com o do Windows.

import { temPrefixoDeTamanho } from '@/lib/tamanhoLetra';

const CP850: Record<string, number> = {
  'á': 0xA0, 'é': 0x82, 'í': 0xA1, 'ó': 0xA2, 'ú': 0xA3, 'à': 0x85, 'è': 0x8A, 'ã': 0xC6, 'õ': 0xE4, 'â': 0x83, 'ê': 0x88, 'ô': 0x93, 'ç': 0x87, 'ü': 0x81,
  'Á': 0xB5, 'É': 0x90, 'Í': 0xD6, 'Ó': 0xE0, 'Ú': 0xE9, 'À': 0xB7, 'Ã': 0xC7, 'Õ': 0xE5, 'Â': 0xB6, 'Ê': 0xD2, 'Ô': 0xE2, 'Ç': 0x80, 'º': 0xA7, 'ª': 0xA6, '°': 0xF8,
};

export const colunasDoPapel = (mm?: number | null) => (mm === 58 || mm === 48 ? 32 : 48);

/** QR Code nativo (01/12/2026): linha `@@QR@@<url>` do conteúdo (o servidor monta o cupom fiscal) vira GS ( k modelo 2,
 *  centralizado, módulo 5, correção M; os bytes 00 nascem aqui, nunca no texto. Igual ao `qrEscPos` do app do Windows. */
export const MARCADOR_QR = '@@QR@@';
export function qrEscPos(url: string): number[] {
  const dados = Array.from(String(url), (ch) => { const c = ch.codePointAt(0)!; return c < 128 ? c : 0x3F; });
  const n = dados.length + 3;
  return [
    0x1B, 0x61, 0x01,
    0x1D, 0x28, 0x6B, 0x04, 0x00, 0x31, 0x41, 0x32, 0x00,
    0x1D, 0x28, 0x6B, 0x03, 0x00, 0x31, 0x43, 0x05,
    0x1D, 0x28, 0x6B, 0x03, 0x00, 0x31, 0x45, 0x31,
    0x1D, 0x28, 0x6B, n & 0xFF, (n >> 8) & 0xFF, 0x31, 0x50, 0x30, ...dados,
    0x1D, 0x28, 0x6B, 0x03, 0x00, 0x31, 0x51, 0x30,
    0x0A, 0x1B, 0x61, 0x00,
  ];
}

/** init, CP850, alinhado à esquerda, negrito; pedido estreito sai em letra dupla; linha `@@QR@@<url>` vira QR; avança e corta. */
export function toEscPos(content: string, paperWidthMm?: number | null): Uint8Array {
  const texto = String(content).replace(/[–—]/g, '-').replace(/…/g, '...').replace(/\r/g, '');
  const maior = texto.split('\n').filter((l) => !l.startsWith(MARCADOR_QR)).reduce((m, l) => Math.max(m, l.length), 0);
  const letraDupla = !temPrefixoDeTamanho(texto) && maior > 0 && maior <= colunasDoPapel(paperWidthMm) / 2; // ver lib/tamanhoLetra.ts
  const out = [0x1B, 0x40, 0x1B, 0x74, 0x02, 0x1B, 0x61, 0x00, 0x1B, 0x45, 0x01];
  if (letraDupla) out.push(0x1D, 0x21, 0x11);
  let depoisDoQr = false;
  texto.split('\n').forEach((linha, i) => {
    if (i > 0 && !depoisDoQr) out.push(0x0A); // o QR já termina com LF
    depoisDoQr = linha.startsWith(MARCADOR_QR);
    if (depoisDoQr) { out.push(...qrEscPos(linha.slice(MARCADOR_QR.length))); return; }
    for (const ch of linha) {
      const c = ch.codePointAt(0)!;
      if (c < 128) out.push(c);
      else out.push(CP850[ch] !== undefined ? CP850[ch] : 0x3F);
    }
  });
  out.push(0x0A, 0x0A, 0x0A, 0x0A, 0x1D, 0x56, 0x42, 0x00);
  return Uint8Array.from(out);
}

/** Margem extra no fim (impressora com `bottom_margin`), igual ao Windows. */
export function comMargem(printer: { bottom_margin?: boolean | null }, content: string): string {
  return printer?.bottom_margin && !content.startsWith('@@PDF@@') ? `${content.replace(/\s+$/, '')}\n${'\n'.repeat(2)}.` : content;
}

/** Bytes do trabalho para a impressora: ESC/POS no modo Direto (`raw`), texto puro UTF-8 no resto (igual ao Windows). */
export function bytesDoTrabalho(printer: { print_mode?: string | null; paper_width_mm?: number | null; bottom_margin?: boolean | null }, content: string): Uint8Array {
  const texto = comMargem(printer, content);
  return printer.print_mode === 'raw' ? toEscPos(texto, printer.paper_width_mm) : new TextEncoder().encode(texto);
}

export function paraBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
