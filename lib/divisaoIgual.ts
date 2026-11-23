// Divisão igual da conta, em centavos (F-01): cada parte = piso do total / pessoas; o resto (centavos) vai de 1 em 1
// para as ÚLTIMAS partes, assim a soma das partes é exatamente o total. Antes: total / pessoas arredondado para
// cima em todas as partes (110,00 / 3 virava 3 x 36,67 = 110,01).
export function dividirIgual(total: number, pessoas: number): number[] {
  const n = Math.max(1, Math.floor(pessoas) || 1);
  const totalCent = Math.round(total * 100);
  const base = Math.floor(totalCent / n);
  const sobra = totalCent - base * n;
  return Array.from({ length: n }, (_, i) => (base + (i >= n - sobra ? 1 : 0)) / 100);
}

// Para a tela: a menor parte (piso) e, quando o centavo sobra, quantas das últimas pagam 1 centavo a mais.
export function resumoDivisaoIgual(total: number, pessoas: number): { base: number; maior: number; qtdMaior: number } {
  const partes = dividirIgual(total, pessoas);
  const base = partes[0];
  const maior = partes[partes.length - 1];
  return { base, maior, qtdMaior: maior > base ? partes.filter((p) => p === maior).length : 0 };
}
