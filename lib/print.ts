// Geração dos documentos impressos (tickets de cozinha/bar, comprovante de mesa/balcão,
// relatório de vendas). Antes o ticket de cozinha e o de bar eram uma cópia exata um do
// outro (só o título mudava) e cada função duplicava o mesmo bloco de HTML/CSS inline.

// formatServiceFeeRate é pura, sem dependência (lib/calc.ts), então importá-la aqui não
// tem nenhum efeito sobre document.write()/o transporte de impressão (iframe oculto) —
// só formatação de string. Task 3 (2026-08-22): evita reimplementar
// `(rate * 100).toFixed(0) + '%'` inline, que já tinha desalinhado deste arquivo com
// lib/calc.ts uma vez.
import { colunasDoTamanho, prefixoDoTamanho, type TamanhoLetra } from '@/lib/tamanhoLetra';
import { formatServiceFeeRate, formatBRL } from './calc';
import { rotuloMotivoDesconto } from './caixaResumo';
// Task 4 (2026-08-22, módulo Caixa): rótulo de forma de pagamento/bandeira
// no comprovante impresso vem sempre daqui — nunca escrito inline aqui
// (regra do projeto, já foi bug real 3x). Sem dependência de volta pra
// print.ts em lib/labels.ts, então importar aqui não cria ciclo.
import { getPaymentEntryLabel, getCourtesyReasonLabel, getCardBrandLabel, nomeComEscolha } from './labels';
import { buildRelatorioHtml, buildTabelaHtml, RELATORIO_STYLES, cabecalho, rodape, type RelatorioMeta } from './reports/relatorioHtml';
import { buildRelatorioCompletoHtml, tabelaContas, ESTILO_COMPLETO, type SecaoRelatorio } from './reports/relatorioCompletoHtml';
import { buildEquipeHtml, buildPessoaHtml } from './reports/relatorioEquipeHtml';
import type { Analise, ContaResumo } from './reports/analiseVendas';
import type { PainelDia } from './reports/painelDia';

// Nome do cliente e observação do pedido são texto livre digitado pelo cliente final e
// vão parar aqui sem passar por nenhum framework de render (é document.write puro) — sem
// escapar, é XSS armazenado (achado de segurança #4 da varredura de 2026-07-02). Aplicada
// em toda interpolação de string dentro dos templates abaixo, mesmo em valores hoje
// controlados internamente (nome de produto/loja), porque escapar não tem custo.
function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Achado real (reunião com o Ramon, 2026-08-25): pedido saía cortado numa
// impressora térmica de 58mm/80mm porque a largura era fixa em 48mm (a
// impressora antiga de uma das lojas). Todo o resto do CSS já usa `%`
// (relativo), então parametrizar só essa única linha basta — sem precisar
// tocar em nenhuma outra regra. `store.config.printer_paper_width_mm`
// (types/index.ts), padrão 48 = comportamento idêntico ao de sempre pras
// lojas que nunca configuraram isso.
// Térmica imprime fino e "cinza" com fonte regular em corpo pequeno (achado ao vivo
// 2026-09-17: "a cor tá fraca, um cinza em vez de preto"): corpo em negrito e
// fontes que crescem com a largura do papel (`k`).
const thermalStyles = (widthMm: 48 | 58 | 80 = 48) => {
  const k = widthMm === 80 ? 1.3 : widthMm === 58 ? 1.1 : 1;
  const px = (n: number) => `${Math.round(n * k * 10) / 10}px`;
  return `
  body { font-family: 'Courier New', Courier, monospace; width: 100%; max-width: ${widthMm}mm; margin: 0; padding: 0; font-size: ${px(10)}; color: #000; font-weight: 700; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .header { text-align: center; border-bottom: 1px dashed #000; padding-bottom: 3px; margin-bottom: 6px; }
  .store-name { font-size: ${px(12)}; font-weight: bold; text-transform: uppercase; }
  .doc-title { font-size: ${px(11)}; font-weight: bold; text-transform: uppercase; margin-top: 2px; }
  .meta { font-size: ${px(8)}; color: #000; margin-top: 2px; }
  .info { margin-bottom: 6px; border-bottom: 1px dashed #000; padding-bottom: 6px; text-align: center; }
  .big-text { font-size: ${px(12)}; font-weight: bold; }
  .item-line { font-size: ${px(12)}; font-weight: bold; margin: 6px 0; line-height: 1.2; }
  .addons { font-size: ${px(11)}; font-weight: bold; margin-top: -3px; margin-bottom: 3px; }
  .obs { margin-top: 3px; font-size: ${px(10)}; text-transform: uppercase; }
  .items-table { width: 100%; border-collapse: collapse; font-size: ${px(10)}; margin-bottom: 6px; border-bottom: 1px dashed #000; padding-bottom: 2px; }
  .items-table th { border-bottom: 1px dashed #000; padding-bottom: 3px; text-align: left; font-weight: 700; }
  .items-table th.right, .items-table td.right { text-align: right; }
  .items-table td { padding: 3px 0; vertical-align: top; }
  .items-table td.right { white-space: nowrap; padding-left: 5px; }
  .summary-table { width: 100%; border-collapse: collapse; font-size: ${px(10)}; }
  .summary-table td { padding: 2px 0; }
  .summary-table td.right { text-align: right; white-space: nowrap; padding-left: 5px; }
  .total { border-top: 1px dashed #000; margin-top: 6px; padding-top: 5px; font-size: ${px(13)}; font-weight: bold; text-align: right; }
  .footer { border-top: 1px dashed #000; margin-top: 10px; padding-top: 5px; text-align: center; font-size: ${px(9)}; color: #000; }
  @media print { @page { margin: 0; size: auto; } body { margin: 0; padding: 0; } }
`;
};

// Impressão via iframe oculto. Substitui o antigo `window.open(..., 'noopener')`,
// que SEMPRE retornava `null` — é o próprio propósito de `noopener`, cortar o
// vínculo com a janela aberta — e fazia as duas funções públicas saírem em
// silêncio, sem imprimir nada, nas 7 lojas, sempre (bug real, reproduzido ao
// vivo, ver AGENTS.md "Impressão").
//
// ATENÇÃO — isto NÃO tem o mesmo isolamento que o `noopener` antigo tinha.
// Um popup com `noopener` corta de propósito o vínculo `window.opener`: o
// popup não enxerga o `window` do painel do lojista logado. Um iframe
// same-origin é o oposto disso — `iframe.contentWindow.parent` é o próprio
// `window` do painel, com acesso total a `localStorage`, ao DOM da página
// logada e a qualquer variável em escopo. Trocar `noopener` por iframe
// resolveu o bug de impressão, mas NÃO preserva isolamento nenhum contra o
// documento pai.
// A única coisa que impede um campo de texto livre (nome do cliente,
// observação do pedido) de rodar JavaScript dentro desse iframe — e dali
// alcançar o painel logado via `parent` — é `escapeHtml()` (definida
// abaixo) aplicada em TODA interpolação. Isso é obrigatório, não
// opcional: ao adicionar qualquer campo novo aos templates deste arquivo,
// passar por `escapeHtml()` sempre, mesmo que o valor pareça controlado
// internamente.
//
// O iframe fica fora do fluxo/visão via posição fora da tela + tamanho 1px —
// nunca `display:none`: vários navegadores (Firefox e Safari incluídos)
// simplesmente não imprimem o conteúdo de um iframe com `display:none`.
// Nenhum atributo `sandbox`: `escapeHtml()` já protege todo o texto livre
// interpolado nos templates abaixo, e um `sandbox` mal configurado pode
// bloquear a própria impressão sem necessidade.
// Fix round 1 (Task 2 review, Important #2): esta função era `void` e saía
// em silêncio nos dois pontos em que `doc`/`contentWindow` vêm `null` —
// exatamente os dois jeitos "novos" (iframe) de reproduzir o mesmo sintoma
// do bug antigo do `window.open(..., 'noopener')`: nada imprime, e nenhum
// chamador tem como saber. Passa a devolver `Promise<boolean>` — `true`
// assim que `win.print()` é chamado sem lançar, `false` em qualquer um dos
// pontos de saída silenciosa (doc/contentWindow ausente) ou se
// `focus()`/`print()` lançar. Isso NÃO garante que o papel saiu da
// impressora (o navegador não devolve esse sinal) — garante exatamente o
// que os pontos de falha documentados abaixo tornavam impossível saber: se
// o transporte de impressão sequer foi acionado. Nenhuma mudança na lógica
// de cleanup/`triggered`/`cleaned`/timeouts abaixo, só a adição do
// `resolve(...)` nos mesmos pontos que já existiam.
function printHtmlDocument(title: string, styles: string, bodyHtml: string): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const iframe = document.createElement('iframe');
    iframe.style.position = 'fixed';
    iframe.style.top = '-10000px';
    iframe.style.left = '-10000px';
    iframe.style.width = '1px';
    iframe.style.height = '1px';
    iframe.style.border = '0';
    iframe.setAttribute('aria-hidden', 'true');
    document.body.appendChild(iframe);

    const doc = iframe.contentDocument;
    if (!doc) {
      iframe.remove();
      resolve(false);
      return;
    }

    // Garante que o iframe some do DOM mesmo em cenários que podem chamar
    // isso mais de uma vez (evento 'afterprint' + timeout de segurança) —
    // imprimir 3x seguidas nunca deixa iframe acumulado.
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      iframe.remove();
    };

    // `settled` impede resolver a promise duas vezes, mesma ideia de
    // `triggered`/`cleaned` abaixo — só um caminho decide o resultado.
    let settled = false;
    const settle = (ok: boolean) => {
      if (settled) return;
      settled = true;
      resolve(ok);
    };

    // `triggered` impede chamar print() duas vezes: o load do iframe e o
    // fallback abaixo podem, em tese, disparar os dois (achado #3 da revisão
    // de código — ver comentário no fallback).
    let triggered = false;
    const triggerPrint = () => {
      if (triggered) return;
      triggered = true;
      const win = iframe.contentWindow;
      if (!win) {
        cleanup();
        settle(false);
        return;
      }
      // `onafterprint` precisa estar armado ANTES de chamar print(), não
      // depois (correção da revisão final de branch, 2026-08-22): em Firefox
      // e WebKit, `window.print()` BLOQUEIA a thread até o diálogo do SO
      // fechar, e o evento 'afterprint' pode disparar DURANTE essa chamada —
      // um handler atribuído só depois que print() retorna (ex.: dentro do
      // `finally` abaixo) nunca é visto por essas engines, porque o evento já
      // passou. Nesse cenário a limpeza caía inteiramente no backstop de 60s,
      // deixando o iframe de 1px no DOM por um minuto inteiro a cada
      // impressão nesses navegadores.
      try {
        win.focus();
        win.onafterprint = cleanup;
        win.print();
        settle(true);
      } catch {
        settle(false);
      } finally {
        // O `finally` continua armando só o backstop (não o `onafterprint`,
        // que já foi armado acima) — isso preserva a garantia original: se
        // `focus()`/`print()` lançar antes de o `onafterprint` acima ter
        // chance de disparar, o iframe ainda precisa de uma rede de
        // segurança pra não vazar pra sempre no DOM.
        // Backstop de última instância, só pra garantir que nada vaza se
        // 'afterprint' nunca disparar (não é evento garantido em toda
        // engine — ex.: Safari mobile). 60s é DELIBERADAMENTE folgado: o
        // valor anterior (3s, achado #2 da revisão) corria risco real de
        // remover o iframe — e com ele o conteúdo que o navegador ainda
        // pode estar lendo pro job de impressão — enquanto o usuário só
        // está escolhendo a impressora ou confirmando o diálogo do SO; 3s
        // não é tempo suficiente pra isso na primeira impressão do turno,
        // com uma impressora ainda não memorizada pelo navegador. Em uso
        // normal 'afterprint' já terá disparado e chamado `cleanup()` bem
        // antes dos 60s (a flag `cleaned` impede dupla remoção); este
        // timeout só chega a agir quando 'afterprint' realmente nunca vem.
        setTimeout(cleanup, 60000);
      }
    };

    iframe.onload = () => {
      // Mesma folga que o setTimeout original (500ms, e que agora também
      // unifica o antigo 400ms que só o relatório de vendas usava — nunca
      // foi uma diferença intencional, era resíduo de dois blocos de código
      // copiados em momentos diferentes): dá tempo do layout/paint assentar
      // antes do print() em navegadores mais lentos.
      setTimeout(triggerPrint, 500);
    };

    // Fallback pro load do iframe nunca disparar (achado #3 da revisão de
    // código: o brief já citava esse risco explicitamente). Depender de um
    // único sinal que pode não vir em toda engine/cenário é exatamente a
    // classe de bug que motivou esta correção inteira — window.open() com
    // noopener retornando null e a função saindo em silêncio, sem imprimir
    // nada e sem erro. Sem este fallback, um 'load' que nunca dispara
    // recriaria o mesmo sintoma, só que por outro caminho. `doc.write()`/
    // `doc.close()` abaixo já rodam de forma síncrona, antes deste timeout
    // poder disparar, então o conteúdo já está pronto independente de qual
    // dos dois caminhos aciona `triggerPrint` primeiro; a flag `triggered`
    // garante que só um deles efetivamente chama print().
    setTimeout(triggerPrint, 1200);

    doc.open();
    doc.write(`
      <html>
        <head>
          <title>${escapeHtml(title)}</title>
          <style>${styles}</style>
        </head>
        <body>${bodyHtml}</body>
      </html>
    `);
    doc.close();
  });
}

// Ponto único de saída de qualquer ticket térmico (cozinha/bar,
// comprovante de mesa/balcão, teste de impressão). No app Android
// (Capacitor), `window.ntbPrinter` existe e sabe falar com a impressora
// de verdade do aparelho (embutida na maquininha, ou Bluetooth pareada)
// — nesse caso, pula o iframe/window.print() (que nem existe de verdade
// numa WebView sem diálogo do sistema por trás) e manda o TEXTO PURO pro
// driver nativo. No navegador normal e no app desktop, `window.ntbPrinter`
// não existe, e o caminho de sempre (HTML + window.print()) continua
// intacto — nenhuma mudança de comportamento pra quem já usa o sistema.
async function openThermalPrint(title: string, bodyHtml: string, paperWidthMm?: 48 | 58 | 80, plainText?: string, interativo = false): Promise<boolean> {
  const nativo = (typeof window !== 'undefined') ? (window as any).ntbPrinter : undefined;
  if (nativo && plainText) {
    let ok = false;
    try {
      const resultado = await nativo.printText({ text: plainText });
      ok = !!resultado?.success;
    } catch {
      ok = false;
    }
    if (ok) return true;
    // Sem impressora que o app conheça (nem embutida nem Bluetooth): se a pessoa
    // pediu na mão, abre a janela de impressão do Android (escolher impressora ou
    // salvar em PDF). Impressão automática (pedido de cozinha) nunca abre janela.
    if (interativo && nativo.printDialog) {
      try {
        const html = `<html><head><title>${escapeHtml(title)}</title><style>${thermalStyles(paperWidthMm)}</style></head><body>${bodyHtml}</body></html>`;
        const r = await nativo.printDialog({ title, html });
        return !!r?.success;
      } catch {
        return false;
      }
    }
    return false;
  }
  return printHtmlDocument(title, thermalStyles(paperWidthMm), bodyHtml);
}

/** Texto pronto (ex.: fechamento de caixa) na impressora deste aparelho, quando a loja não tem impressora de rede/USB para ele. */
const semAcentoMotivo = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');

export function printPlainTextThermal(title: string, text: string, paperWidthMm?: 48 | 58 | 80): Promise<boolean> {
  const body = `<pre style="font-family:monospace;font-size:11px;white-space:pre-wrap;margin:0">${escapeHtml(text)}</pre>`;
  return openThermalPrint(title, body, paperWidthMm, text, true);
}

// Pedido de CANCELAMENTO: mesmo pedido, mas avisa a cozinha/bar que o que estava
// feito/na fila foi cancelado (quem cancelou e o motivo).
export interface CancelamentoTicket { por?: string | null; motivo?: string | null }

export interface KitchenTicketLine {
  quantity: number;
  productName: string;
  addons?: string;
  observation?: string;
  /** Alergênicos do produto (ex.: ['glúten', 'frutos do mar']) — sai em destaque no pedido. */
  alergenicos?: string[];
}

// Um pedido confirmado com vários itens do mesmo destino sai num pedido só.
// Sem `items`, o ticket é de um item só (quantity/productName), como sempre foi.
function kitchenTicketLines(opts: {
  items?: KitchenTicketLine[];
  quantity?: number;
  productName?: string;
  addons?: string;
  observation?: string;
}): KitchenTicketLine[] {
  const linhas = opts.items && opts.items.length > 0
    ? opts.items
    : [{ quantity: opts.quantity ?? 1, productName: opts.productName ?? '', addons: opts.addons, observation: opts.observation }];
  // "Acarajé ou Abará" + "8 bolinhos de acarajé" sai só "8 bolinhos de acarajé" (nomeComEscolha, lib/labels.ts).
  return linhas.map((l) => {
    const opcoes = (l.addons || '').split(', ').filter(Boolean).map((name) => ({ name }));
    const { nome, adicionais } = nomeComEscolha(l.productName, opcoes);
    return nome === l.productName ? l : { ...l, productName: nome, addons: adicionais.map((o) => o.name).join(', ') || undefined };
  });
}

export function printKitchenTicket(opts: {
  kind: 'COZINHA' | 'BAR';
  storeName?: string;
  orderType: string;
  identifier: string;
  client?: string | null;
  lancadoPor?: string | null; // "Garçom: Fulano" (funcaoNoTicket, lib/labels.ts)
  quantity?: number;
  productName?: string;
  addons?: string;
  observation?: string;
  items?: KitchenTicketLine[];
  orderIdShort: string;
  paperWidthMm?: 48 | 58 | 80;
  interativo?: boolean;
  cancelamento?: CancelamentoTicket;
}): Promise<boolean> {
  const linhas = kitchenTicketLines(opts);
  const itensHtml = linhas.map((l) => `
    <div class="item-line">${opts.cancelamento ? 'CANCELAR: ' : ''}${l.quantity}x ${escapeHtml(l.productName)}</div>
    ${l.addons ? `<div class="addons">Adicional: ${escapeHtml(l.addons)}</div>` : ''}
    ${l.observation ? `<div class="obs">OBS: ${escapeHtml(l.observation)}</div>` : ''}
    ${l.alergenicos && l.alergenicos.length > 0 ? `<div class="obs" style="font-weight:800;border:2px solid #000;padding:2px 4px;margin-top:2px">ALERGIA: ${escapeHtml(l.alergenicos.join(', ').toUpperCase())}</div>` : ''}`).join('');
  const body = `
    <div class="header">
      ${opts.storeName ? `<div class="store-name">${escapeHtml(opts.storeName)}</div>` : ''}
      <div class="doc-title">${opts.cancelamento ? `CANCELAMENTO — ${escapeHtml(opts.kind)}` : escapeHtml(opts.kind)}</div>
      <div class="meta">${new Date().toLocaleString()}</div>
    </div>
    ${opts.cancelamento ? '<div class="big-text">*** PEDIDO CANCELADO ***</div>' : ''}
    <div class="info">
      <div class="big-text">${escapeHtml(opts.orderType)}: ${escapeHtml(opts.identifier)}</div>
      ${opts.client ? `<div>Cliente: ${escapeHtml(opts.client)}</div>` : ''}
      ${opts.lancadoPor ? `<div>${escapeHtml(opts.lancadoPor)}</div>` : ''}
    </div>
    ${itensHtml}
    ${opts.cancelamento?.por ? `<div>Por: ${escapeHtml(opts.cancelamento.por)}</div>` : ''}
    ${opts.cancelamento?.motivo ? `<div class="obs">Motivo: ${escapeHtml(opts.cancelamento.motivo)}</div>` : ''}
    <div class="footer">Pedido #${escapeHtml(opts.orderIdShort)}</div>
  `;
  const plainText = buildKitchenTicketText({
    kind: opts.kind, storeName: opts.storeName, orderType: opts.orderType, identifier: opts.identifier,
    client: opts.client, lancadoPor: opts.lancadoPor, items: linhas, orderIdShort: opts.orderIdShort, cancelamento: opts.cancelamento,
  });
  return openThermalPrint(`Ticket ${opts.kind === 'COZINHA' ? 'Cozinha' : 'Bar'}`, body, opts.paperWidthMm, plainText, opts.interativo);
}

// Aba "Impressão" (2026-08-27, migration 061): versão em TEXTO PURO do
// mesmo ticket acima, pro agente local (print-agent/) mandar direto por
// socket de rede (ESC/POS) ou impressora USB do sistema — esses caminhos
// não passam pelo navegador/window.print(), então não faz sentido HTML.
// Mantido como texto simples (sem comando ESC/POS de formatação) de
// propósito: praticamente toda impressora térmica de rede aceita texto
// puro + quebra de linha direto na porta 9100 (RAW/JetDirect) e já
// quebra/corta razoavelmente sozinha — comandos de negrito/corte
// específicos por fabricante ficam de fora deste MVP.
// Chute conservador de caracteres por linha em Font A (12x24, o padrão de
// fábrica de praticamente toda impressora térmica ESC/POS) por largura de
// papel — sem enviar nenhum comando ESC/POS de fonte, é só pra quebrar a
// linha ANTES de mandar, senão a impressora quebra sozinha no meio da
// palavra. Aproximado de propósito (varia por fabricante) — é conteúdo de
// TESTE, não precisa ser exato.
const CHARS_PER_LINE: Record<48 | 58 | 80, number> = { 48: 32, 58: 32, 80: 48 };

function wrapLine(text: string, maxChars: number): string[] {
  const words = text.split(' ');
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    if ((current + ' ' + word).trim().length > maxChars) {
      if (current) lines.push(current);
      current = word;
    } else {
      current = (current + ' ' + word).trim();
    }
  }
  if (current) lines.push(current);
  return lines;
}

// Aba "Impressão" → "Imprimir teste" (2026-08-27): ticket TOTALMENTE
// genérico, sem nenhum dado de pedido/mesa/cliente real — só existe pra
// validar que a impressora física recebe e imprime texto de ponta a
// ponta (rede/USB, via agente local). Nunca reaproveitar pra nada que
// pareça um documento oficial (sem CNPJ, sem valor, sem "NOTA FISCAL").
export function buildGenericTestTicketText(paperWidthMm: 48 | 58 | 80, storeName?: string): string {
  const maxChars = CHARS_PER_LINE[paperWidthMm];
  const divider = '-'.repeat(maxChars);
  const lines: string[] = [];
  if (storeName) lines.push(...wrapLine(storeName.toUpperCase(), maxChars));
  lines.push('TESTE DE IMPRESSAO');
  lines.push(`Papel: ${paperWidthMm}mm (~${maxChars} col.)`);
  lines.push(new Date().toLocaleString('pt-BR'));
  lines.push(divider);
  lines.push('1x Produto de teste A');
  lines.push('2x Produto de teste B, com nome mais comprido pra testar a quebra de linha');
  lines.push('...'.padEnd(maxChars, ' ').slice(0, maxChars));
  lines.push(divider);
  lines.push('Se este texto saiu legivel e sem cortar');
  lines.push('palavra no meio, a largura esta correta.');
  lines.push(divider);
  lines.push('Documento sem valor fiscal -- so teste.');
  lines.push('\n\n\n');
  return lines.flatMap((l) => (l.length > maxChars ? wrapLine(l, maxChars) : [l])).join('\n');
}

// Mesmo ticket genérico acima, mas pro caminho browser_default
// (window.print(), respeitando o CSS de largura real via thermalStyles —
// diferente do texto puro, aqui a largura em mm importa de verdade).
export function printGenericTestTicket(paperWidthMm: 48 | 58 | 80, storeName?: string): Promise<boolean> {
  const body = `
    <div class="header">
      ${storeName ? `<div class="store-name">${escapeHtml(storeName)}</div>` : ''}
      <div class="doc-title">TESTE DE IMPRESSÃO</div>
      <div class="meta">Papel: ${paperWidthMm}mm — ${new Date().toLocaleString()}</div>
    </div>
    <div class="item-line">1x Produto de teste A</div>
    <div class="item-line">2x Produto de teste B, com nome mais comprido pra testar a quebra de linha</div>
    <div class="footer">Documento sem valor fiscal — só teste.</div>
  `;
  const plainText = buildGenericTestTicketText(paperWidthMm, storeName);
  return openThermalPrint('Teste de Impressão', body, paperWidthMm, plainText, true);
}

// ── Layout de texto das comandas/contas (impressora térmica) ───────────────────────────
// Colunas por largura do papel (Font A): 80 mm = 48, 58 mm = 32. Sem informar, 80 mm (padrão
// do cadastro de impressoras). Só ASCII de desenho ('=', '-'), sem caractere que o driver
// possa trocar por '?'.
export const colunasDoPapel = (mm?: number | null): number => {
  if (mm === 58 || mm === 48) return 32;
  if (mm === 80) return 48;
  // Sem largura configurada: a maquininha Android (papel de 58 mm) usa 32; o resto, 80 mm.
  return typeof window !== 'undefined' && (window as any).ntbPrinter ? 32 : 48;
};
const centralizar = (texto: string, w: number): string => (texto.length >= w ? texto : ' '.repeat(Math.floor((w - texto.length) / 2)) + texto);
// esquerda + direita na mesma linha, direita colada na borda; se não couber, corta a esquerda.
const esqDir = (esq: string, dir: string, w: number): string => {
  const espaco = w - esq.length - dir.length;
  if (espaco >= 1) return esq + ' '.repeat(espaco) + dir;
  return esq.slice(0, Math.max(0, w - dir.length - 1)) + ' ' + dir;
};

// Pedido de cozinha/bar usa MENOS colunas que a conta: o driver calcula a fonte pra caber as colunas
// na largura do papel, então menos colunas = letra maior (pedido do Ramon, 2026-09-29: fonte pequena).
export const colunasDaComanda = (mm?: number | null, modoDireto = false): number => {
  // Modo direto (ESC/POS): a própria térmica imprime em LETRA DUPLA (metade das colunas: 24 no 80 mm, 16 no 58 mm).
  if (modoDireto) return colunasDoPapel(mm) / 2;
  return colunasDoPapel(mm) === 32 ? 22 : 32;
};

export function buildKitchenTicketText(opts: {
  kind: 'COZINHA' | 'BAR';
  storeName?: string;
  orderType: string;
  identifier: string;
  client?: string | null;
  lancadoPor?: string | null; // "Garçom: Fulano" (funcaoNoTicket, lib/labels.ts)
  quantity?: number;
  productName?: string;
  addons?: string;
  observation?: string;
  items?: KitchenTicketLine[];
  orderIdShort: string;
  cancelamento?: CancelamentoTicket;
  paperWidthMm?: number | null;
  // Nome do setor/impressora no cabeçalho (ex.: "PIZZARIA"); sem ele, o destino (COZINHA/BAR).
  titulo?: string;
  // Impressora em modo direto (ESC/POS): diagrama pra letra dupla.
  modoDireto?: boolean;
  // Tamanho da letra do pedido no modo direto (lib/tamanhoLetra.ts, por loja). Sem informar = Extra grande (o de sempre).
  tamanho?: TamanhoLetra;
}): string {
  const tamanho: TamanhoLetra = opts.modoDireto ? (opts.tamanho ?? 'extra') : 'extra';
  const W = opts.modoDireto && tamanho !== 'extra' ? colunasDoTamanho(opts.paperWidthMm, tamanho) : colunasDaComanda(opts.paperWidthMm, opts.modoDireto);
  const dupla = '='.repeat(W);
  const simples = '-'.repeat(W);
  const nomeDoSetor = opts.titulo || opts.kind;
  const agora = new Date();
  const dataHora = `${agora.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })} ${agora.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`;
  const lines: string[] = [dupla];
  if (opts.storeName) wrapLine(opts.storeName.toUpperCase(), W).forEach((t) => lines.push(centralizar(t, W)));
  lines.push(centralizar(opts.cancelamento ? `CANCELAMENTO - ${nomeDoSetor}` : nomeDoSetor, W));
  if (opts.cancelamento) lines.push(centralizar('*** PEDIDO CANCELADO ***', W));
  lines.push(dupla);
  lines.push(esqDir(opts.identifier, dataHora, W));
  if (opts.client) lines.push(...wrapLine(`Cliente: ${opts.client}`, W));
  if (opts.lancadoPor) lines.push(...wrapLine(opts.lancadoPor, W));
  lines.push(simples);
  kitchenTicketLines(opts).forEach((l) => {
    const principal = `${opts.cancelamento ? 'CANCELAR: ' : ''}${l.quantity}x ${l.productName}`;
    wrapLine(principal, W - 4).forEach((t, n) => lines.push(n === 0 ? t : `    ${t}`));
    if (l.addons) wrapLine(`+ ${l.addons}`, W - 4).forEach((t) => lines.push(`    ${t}`));
    if (l.observation) wrapLine(`OBS: ${l.observation.toUpperCase()}`, W - 4).forEach((t) => lines.push(`    ${t}`));
    if (l.alergenicos && l.alergenicos.length > 0) wrapLine(`** ALERGIA: ${l.alergenicos.join(', ').toUpperCase()} **`, W - 4).forEach((t) => lines.push(`    ${t}`));
    lines.push(simples);
  });
  if (opts.cancelamento?.por) lines.push(...wrapLine(`Por: ${opts.cancelamento.por}`, W));
  if (opts.cancelamento?.motivo) lines.push(...wrapLine(`Motivo: ${opts.cancelamento.motivo}`, W));
  lines.push(`Pedido #${opts.orderIdShort}`);
  lines.push(dupla);
  lines.push('\n\n\n');
  return prefixoDoTamanho(tamanho) + lines.join('\n');
}

// 20/10/2026 (Tai/Ramon/Andrey, ODARA): o nome de quem LANÇOU saía como "Cliente: Talislane Silva" embaixo de cada item.
// Agora o nome da equipe sai uma vez só, no fim dos itens ("Atendente: ..."); o nome que o cliente digitou no QR continua por item.
function atendentesDaConta(items: BillReceiptItem[]): string[] {
  return [...new Set(items.filter((i) => i.porEquipe && i.client).map((i) => String(i.client).trim()).filter(Boolean))];
}
const clienteDoItem = (i: BillReceiptItem): string | null => (i.porEquipe ? null : i.client || null);
const linhaAtendentes = (nomes: string[]) => `${nomes.length > 1 ? 'Atendentes' : 'Atendente'}: ${nomes.join(', ')}`;

export interface BillReceiptItem {
  quantity: number;
  name: string;
  total: number;
  // Achado real (reunião com o Ramon, 2026-08-25): em mesa com várias
  // pessoas pedindo pelo próprio celular, a tela ("Ver Comanda") já mostra
  // quem pediu cada item (parseItemNote), mas o comprovante IMPRESSO nunca
  // teve esse campo — cliente via certo na tela e sumia no papel.
  client?: string | null;
  // 20/10/2026: `client` veio da EQUIPE (garçom/caixa lançou, o nome é de quem lançou) e não do cliente pelo QR.
  porEquipe?: boolean;
}

// Task 3 (2026-08-22): estado explícito da taxa de serviço nesta conta —
// antes o comprovante só tinha `serviceFee?: number` e, quando ausente, a
// linha inteira sumia (ambíguo: cliente não tinha como saber, no papel, se
// a loja simplesmente não cobra taxa ou se esqueceram de imprimir). Também
// corrige um achado real: o template tinha "Taxa de Serviço (10%)"
// hardcoded, ignorando `store.config.service_fee_rate` — `rate` aqui é
// SEMPRE o percentual de verdade da loja (lib/calc.ts SERVICE_FEE_RATE só
// como fallback no caller), nunca um literal.
//
// Ausente (`undefined`) = documento sem nenhum conceito de taxa de serviço
// (hoje só o comprovante de balcão, que estruturalmente nunca cobra taxa —
// não é "ambíguo", é inaplicável). Qualquer comprovante de MESA deve
// sempre passar este objeto.
export interface BillServiceFeeInfo {
  /** Taxa está sendo cobrada nesta conta específica. */
  charged: boolean;
  /** Percentual real da loja (nunca hardcoded). */
  rate: number;
  /** Valor calculado da taxa; só relevante quando charged=true. */
  amount: number;
  /** Loja cobra por padrão, mas a taxa foi removida desta mesa específica
   * (direito do cliente, ver `tables.service_fee_removed`). */
  removedForTable: boolean;
}

// Task 4 (2026-08-22, módulo Caixa): forma(s) de pagamento já recebida(s) —
// o mesmo shape que o modal de pagamento monta e persiste em
// orders.payment_details (StoreModule.tsx, handleFinishPayment/
// paymentMethods), nunca recalculado aqui. `changeDue` também vem pronto
// (lib/calc.ts calculateChange), este arquivo só formata.
export interface BillPaymentMethodDetail {
  method: string;
  amount: number;
  /** Só relevante pra CREDIT/DEBIT — catálogo fechado, ver CARD_BRAND_LABELS. */
  brand?: string | null;
}

export interface BillPaymentInfo {
  methods: BillPaymentMethodDetail[];
  changeDue: number;
}

export function printBillReceipt(opts: {
  storeName: string;
  cnpj?: string | null;
  label: string;
  items: BillReceiptItem[];
  subtotal: number;
  serviceFee?: BillServiceFeeInfo;
  // Desconto dado pelo gerente (ticket 02). Opcional e aditivo: sem ele o comprovante é igual ao de antes. `total` já vem líquido.
  discount?: { amount: number; label: string };
  total: number;
  // Opcional e aditivo: o único chamador anterior a esta task
  // (printTableBill em StoreModule.tsx, usado ANTES do pagamento pra
  // conferência da conta) nunca passa isto — continua idêntico. Só o
  // comprovante impresso DEPOIS do caixa finalizar preenche este campo.
  payment?: BillPaymentInfo;
  paperWidthMm?: 48 | 58 | 80;
}): Promise<boolean> {
  const feeRow = opts.serviceFee
    ? opts.serviceFee.charged
      ? `<tr><td>Taxa de Serviço (${formatServiceFeeRate(opts.serviceFee.rate)} opcional)</td><td class="right">R$ ${formatBRL(opts.serviceFee.amount)}</td></tr>`
      : `<tr><td colspan="2" style="font-style:italic;">${
          opts.serviceFee.removedForTable
            ? 'Taxa de serviço opcional removida nesta mesa'
            : 'Este estabelecimento não cobra taxa de serviço'
        }</td></tr>`
    : '';
  // Fix round 2 (Group A1): getPaymentMethodLabel/getCardBrandLabel só
  // devolvem texto de catálogo fechado quando o valor bate um dos
  // LABELS conhecidos — mas ambas caem no fallback `LABELS[x] || x`
  // quando não bate, devolvendo o valor CRU de volta. Isso deixa de ser
  // seguro assim que o valor vem de `payment_details` jsonb gravado por
  // `close_table_orders_secure`, que aceita jsonb arbitrário de qualquer
  // um com a anon key (não só da sessão atual do lojista) — na estação
  // (EstacaoModule.tsx) esse jsonb é lido de volta e impresso sem ter
  // passado pela UI que restringe a um catálogo fixo. Mesma classe de
  // XSS armazenado já corrigida em 2026-07-02 (ver cabeçalho do
  // arquivo): escapar sempre, mesmo em valor "normalmente" de catálogo
  // fechado.
  const paymentRows = opts.payment
    ? opts.payment.methods
        .map((m) => {
          const brandSuffix = m.brand ? ` (${escapeHtml(getCardBrandLabel(m.brand))})` : '';
          return `<tr><td>${escapeHtml(getPaymentEntryLabel(m))}${brandSuffix}</td><td class="right">R$ ${formatBRL(m.amount)}</td></tr>`;
        })
        .join('')
    : '';
  const changeRow =
    opts.payment && opts.payment.changeDue > 0
      ? `<tr><td>Troco</td><td class="right">R$ ${formatBRL(opts.payment.changeDue)}</td></tr>`
      : '';
  const paymentSection = opts.payment
    ? `<table class="summary-table" style="margin-top:6px;border-top:1px dashed #000;padding-top:4px;">
        <tr><td colspan="2" style="font-weight:bold;">FORMA DE PAGAMENTO</td></tr>
        ${paymentRows}
        ${changeRow}
      </table>`
    : '';
  const body = `
    <div class="header">
      <div class="store-name">${escapeHtml(opts.storeName)}</div>
      <div class="meta">CNPJ: ${escapeHtml(opts.cnpj || 'não informado')}</div>
      <div class="meta">${new Date().toLocaleString()}</div>
    </div>
    <div class="info"><div class="big-text">${escapeHtml(opts.label)}</div></div>
    <table class="items-table">
      <thead>
        <tr><th style="width:15%">QTD</th><th style="width:55%">ITEM</th><th class="right" style="width:30%">R$</th></tr>
      </thead>
      <tbody>
        ${opts.items
          .map(
            (i) => `
          <tr>
            <td>${i.quantity}x</td>
            <td style="padding-right:4px;">${escapeHtml(i.name)}${clienteDoItem(i) ? `<div style="font-size:10px;color:#000;">Cliente: ${escapeHtml(clienteDoItem(i) as string)}</div>` : ''}</td>
            <td class="right">${formatBRL(i.total)}</td>
          </tr>`
          )
          .join('')}
      </tbody>
    </table>
    ${atendentesDaConta(opts.items).length ? `<div style="font-size:10px;margin-top:2px;">${escapeHtml(linhaAtendentes(atendentesDaConta(opts.items)))}</div>` : ''}
    ${
      opts.serviceFee
        ? `<table class="summary-table">
            <tr><td>Subtotal</td><td class="right">R$ ${formatBRL(opts.subtotal)}</td></tr>
            ${feeRow}
          </table>`
        : ''
    }
    ${opts.discount && opts.discount.amount > 0 ? `<table class="summary-table"><tr><td>Desconto (${escapeHtml(opts.discount.label)})</td><td class="right">- R$ ${formatBRL(opts.discount.amount)}</td></tr></table>` : ''}
    <div class="total">TOTAL: R$ ${formatBRL(opts.total)}</div>
    ${paymentSection}
    <div class="footer">Obrigado pela preferência!</div>
  `;
  const plainText = buildBillReceiptText(opts);
  return openThermalPrint(`Comprovante - ${opts.label}`, body, opts.paperWidthMm, plainText, true);
}

// Achado ao vivo (2026-08-28, loja real com 3 impressoras cabeadas —
// Cozinha/Bar/Caixa): a impressora do Caixa precisa do COMPROVANTE de
// pagamento (não ticket de pedido), mas via rede/USB (agente local) em
// vez de window.print(). Mesmo texto de printBillReceipt, em texto puro,
// reaproveitando wrapLine/CHARS_PER_LINE já usados pelo ticket de teste
// genérico acima.
export function buildBillReceiptText(opts: {
  storeName: string;
  cnpj?: string | null;
  label: string;
  items: BillReceiptItem[];
  subtotal: number;
  serviceFee?: BillServiceFeeInfo;
  // Desconto dado pelo gerente (ticket 02). Opcional e aditivo: sem ele o comprovante é igual ao de antes. `total` já vem líquido.
  discount?: { amount: number; label: string };
  total: number;
  payment?: BillPaymentInfo;
  paperWidthMm?: number | null;
}): string {
  // Estilo "pré-nota": cabeçalho centralizado, blocos separados por linha, colunas
  // QTD / ITEM / VALOR alinhadas, total destacado. NÃO é documento fiscal (avisa no rodapé).
  const W = colunasDoPapel(opts.paperWidthMm);
  const dupla = '='.repeat(W);
  const simples = '-'.repeat(W);
  const lines: string[] = [dupla];
  wrapLine(opts.storeName.toUpperCase(), W).forEach((t) => lines.push(centralizar(t, W)));
  if (opts.cnpj) lines.push(centralizar(`CNPJ: ${opts.cnpj}`, W));
  lines.push(dupla);
  lines.push(centralizar(opts.payment ? 'COMPROVANTE DE PAGAMENTO' : 'CONFERÊNCIA DE CONSUMO', W));
  lines.push(...wrapLine(opts.label, W));
  lines.push(new Date().toLocaleString('pt-BR'));
  lines.push(simples);
  lines.push(esqDir('QTD ITEM', 'VALOR', W));
  lines.push(simples);
  opts.items.forEach((i) => {
    const valor = formatBRL(i.total);
    const nomeW = Math.max(10, W - 4 - valor.length - 1);
    const partes = wrapLine(i.name, nomeW);
    partes.forEach((parte, n) => {
      lines.push(n === 0 ? `${`${i.quantity}x`.padEnd(4)}${esqDir(parte, valor, W - 4)}` : `    ${parte}`);
    });
    const cliente = clienteDoItem(i);
    if (cliente) lines.push(`    Cliente: ${cliente}`);
  });
  const atendentes = atendentesDaConta(opts.items);
  if (atendentes.length) lines.push(...wrapLine(linhaAtendentes(atendentes), W));
  lines.push(simples);
  if (opts.serviceFee) {
    lines.push(esqDir('Subtotal', `R$ ${formatBRL(opts.subtotal)}`, W));
    if (opts.serviceFee.charged) {
      lines.push(esqDir(`Taxa de Serviço (${formatServiceFeeRate(opts.serviceFee.rate)})`, `R$ ${formatBRL(opts.serviceFee.amount)}`, W));
    } else {
      lines.push(...wrapLine(opts.serviceFee.removedForTable ? 'Taxa de serviço opcional removida nesta mesa' : 'Este estabelecimento não cobra taxa de serviço', W));
    }
  }
  if (opts.discount && opts.discount.amount > 0) {
    lines.push(esqDir(`Desconto (${semAcentoMotivo(opts.discount.label)})`, `- R$ ${formatBRL(opts.discount.amount)}`, W));
  }
  lines.push(dupla);
  lines.push(esqDir('TOTAL', `R$ ${formatBRL(opts.total)}`, W));
  lines.push(dupla);
  if (opts.payment) {
    lines.push('FORMA DE PAGAMENTO');
    opts.payment.methods.forEach((m) => {
      const brandSuffix = m.brand ? ` (${getCardBrandLabel(m.brand)})` : '';
      lines.push(esqDir(`${semAcentoMotivo(getPaymentEntryLabel(m))}${brandSuffix}`, `R$ ${formatBRL(m.amount)}`, W));
    });
    if (opts.payment.changeDue > 0) lines.push(esqDir('Troco', `R$ ${formatBRL(opts.payment.changeDue)}`, W));
    lines.push(simples);
  }
  lines.push(centralizar('*** SEM VALOR FISCAL ***', W));
  lines.push(centralizar('Obrigado pela preferência!', W));
  lines.push('\n\n\n');
  return lines.join('\n');
}

// Achado ao vivo, loja Sertão (2026-09-15): tentativa anterior de
// auto-imprimir o PDF real do cupom (DANFCe/DANFe, com QR Code) direto na
// térmica saiu ilegível — o PDF é desenhado pra A4/Letter, não dá pra
// mandar "cru" pra um rolo de 80mm sem virar ruído. Solução: um resumo em
// TEXTO PURO com os dados que a SEFAZ exige que o cliente consiga
// conferir (chave de acesso, número, série, protocolo, ambiente) pela
// MESMA fila (print_jobs) já usada e testada pro comprovante — reaproveita
// o mesmo `enqueueReceiptPrintJobs`/impressora USB do destino 'receipt',
// nunca o PDF. Isto NÃO substitui o DANFCe/DANFe oficial (que continua
// disponível em Administração → Notas Fiscais e abre como PDF pro
// operador que precisar) — é um comprovante físico rápido de que a nota
// foi emitida, com o essencial pra conferência manual.
export function buildFiscalCupomText(opts: {
  storeName: string;
  nota: { modelo: '55' | '65'; ambiente: 'homologacao' | 'producao'; numero: number | null; serie: number | null; chave_acesso: string | null; protocolo: string | null; valor_total: number | null };
  paperWidthMm?: 48 | 58 | 80;
}): string {
  const maxChars = CHARS_PER_LINE[opts.paperWidthMm || 48];
  const divider = '-'.repeat(maxChars);
  const { nota } = opts;
  const lines: string[] = [];
  lines.push(...wrapLine(opts.storeName.toUpperCase(), maxChars));
  lines.push(nota.modelo === '65' ? 'CUPOM FISCAL (NFC-e)' : 'NOTA FISCAL (NF-e)');
  if (nota.ambiente === 'homologacao') {
    lines.push(...wrapLine('AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL', maxChars));
  }
  lines.push(new Date().toLocaleString('pt-BR'));
  lines.push(divider);
  lines.push(`Numero: ${nota.numero ?? '-'}  Serie: ${nota.serie ?? '-'}`);
  if (nota.valor_total != null) lines.push(`Valor total: R$ ${formatBRL(nota.valor_total)}`);
  lines.push(divider);
  lines.push('Chave de acesso:');
  if (nota.chave_acesso) {
    // Formato tradicional do DANFE/DANFCe: blocos de 4 dígitos.
    lines.push(...wrapLine(nota.chave_acesso.replace(/(\d{4})(?=\d)/g, '$1 '), maxChars));
  } else {
    lines.push('-');
  }
  if (nota.protocolo) {
    lines.push(divider);
    lines.push('Protocolo de autorizacao:');
    lines.push(...wrapLine(nota.protocolo, maxChars));
  }
  lines.push(divider);
  lines.push(...wrapLine('Consulte o documento fiscal completo (com QR Code) em Administracao -> Notas Fiscais.', maxChars));
  lines.push('\n\n\n');
  return lines.join('\n');
}

const REPORT_STYLES = `
  body { font-family: Arial, Helvetica, sans-serif; color: #111; margin: 24px; font-size: 13px; }
  .report-header { text-align: center; border-bottom: 2px solid #111; padding-bottom: 12px; margin-bottom: 16px; }
  .report-header h1 { font-size: 20px; margin: 0 0 4px; }
  .report-header p { margin: 2px 0; color: #444; font-size: 12px; }
  table { width: 100%; border-collapse: collapse; margin-top: 8px; }
  th, td { padding: 6px 8px; border-bottom: 1px solid #ddd; text-align: left; }
  th { background: #f3f3f3; text-transform: uppercase; font-size: 11px; letter-spacing: .02em; }
  td.right, th.right { text-align: right; }
  tfoot td { font-weight: bold; border-top: 2px solid #111; }
  .items-summary-row td { padding-top: 0; padding-bottom: 8px; font-size: 11px; color: #555; font-style: italic; }
  @media print { @page { margin: 16mm; } }
`;

export interface SalesReportRow {
  date: string;
  type: string;
  customer: string;
  items: number;
  // Texto livre listando os itens vendidos na linha (produto + adicional,
  // ex.: "2x Pizza Marguerita (Catupiry), 1x Coca-Cola"). Opcional pra não
  // quebrar quem ainda só manda a contagem em `items`.
  itemsSummary?: string;
  total: number;
  // Achado real (auditoria "o que falta", 2026-08-27 — item B13 da
  // reunião): a contabilidade precisa saber quanto do faturamento é taxa
  // de serviço (repasse, não receita própria) pra calcular a dedução de
  // imposto certa — hoje esse valor não aparecia em nenhum relatório,
  // só embutido no total. Opcional: balcão estruturalmente nunca cobra.
  serviceFee?: number;
}

// Relatório no app do computador: o Chromium roda com kiosk-printing, e window.print() mandaria o relatório inteiro, sem
// perguntar, para a impressora padrão (a térmica do caixa). Lá vira "Salvar PDF"; no navegador segue a janela de impressão.
function imprimirRelatorio(title: string, styles: string, bodyHtml: string): Promise<boolean> {
  const salvar = typeof window !== 'undefined' ? (window as unknown as { electronApp?: { salvarPdf?: (p: { title: string; html: string }) => Promise<{ ok: boolean }> } }).electronApp?.salvarPdf : undefined;
  if (!salvar) return printHtmlDocument(title, styles, bodyHtml);
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>${styles}</style></head><body>${bodyHtml}</body></html>`;
  return salvar({ title, html }).then((r) => !!r?.ok, () => false);
}

export function printSalesReport(opts: {
  storeName: string;
  periodLabel: string;
  rows: SalesReportRow[];
  totalRevenue: number;
  totalServiceFee?: number;
}): Promise<boolean> {
  const body = `
    <div class="report-header">
      <h1>${escapeHtml(opts.storeName)}</h1>
      <p>Relatório de Vendas</p>
      <p>${escapeHtml(opts.periodLabel)} · ${opts.rows.length} ${opts.rows.length === 1 ? 'venda' : 'vendas'}</p>
    </div>
    <table>
      <thead>
        <tr><th>Data</th><th>Tipo</th><th>Cliente / Mesa</th><th class="right">Itens</th><th class="right">Taxa Serviço</th><th class="right">Total</th></tr>
      </thead>
      <tbody>
        ${opts.rows
          .map(
            (r) => `
          <tr>
            <td>${escapeHtml(r.date)}</td>
            <td>${escapeHtml(r.type)}</td>
            <td>${escapeHtml(r.customer)}</td>
            <td class="right">${r.items}</td>
            <td class="right">${r.serviceFee ? `R$ ${formatBRL(r.serviceFee)}` : '—'}</td>
            <td class="right">R$ ${formatBRL(r.total)}</td>
          </tr>
          ${r.itemsSummary ? `<tr class="items-summary-row"><td colspan="6">${escapeHtml(r.itemsSummary)}</td></tr>` : ''}`
          )
          .join('')}
      </tbody>
      <tfoot>
        ${
          opts.totalServiceFee
            ? `<tr><td colspan="4">Total de taxa de serviço no período (repasse, não receita própria)</td><td class="right">R$ ${formatBRL(opts.totalServiceFee)}</td><td></td></tr>`
            : ''
        }
        <tr><td colspan="5">Total do período</td><td class="right">R$ ${formatBRL(opts.totalRevenue)}</td></tr>
      </tfoot>
    </table>
  `;
  return imprimirRelatorio(`Relatório de Vendas - ${opts.storeName}`, REPORT_STYLES, body);
}

// Relatório do dia (A4). "Salvar como PDF" é pelo próprio diálogo de impressão do navegador.
export function printRelatorioDia(p: PainelDia, m: RelatorioMeta): Promise<boolean> {
  return imprimirRelatorio(`Relatório do dia - ${m.loja} - ${m.periodoLabel}`, RELATORIO_STYLES, buildRelatorioHtml(p, m));
}

// Qualquer relatório em tabela (análise por hora/operador, turno, exceções) com o mesmo cabeçalho e rodapé.
// Relatório completo (25/10/2026): o painel inteiro ou só as seções escolhidas, ou uma lista de contas clicada.
export function printRelatorioCompleto(a: Analise, m: RelatorioMeta, secoes?: SecaoRelatorio[]): Promise<boolean> {
  return imprimirRelatorio(`${m.titulo ?? 'Relatório completo'} - ${m.loja} - ${m.periodoLabel}`, RELATORIO_STYLES + ESTILO_COMPLETO, buildRelatorioCompletoHtml(a, m, secoes));
}
export function printListaDeContas(titulo: string, contas: ContaResumo[], m: RelatorioMeta): Promise<boolean> {
  return imprimirRelatorio(`${titulo} - ${m.loja} - ${m.periodoLabel}`, RELATORIO_STYLES + ESTILO_COMPLETO, `${cabecalho(m, titulo)}${tabelaContas(titulo, contas)}${rodape}`);
}

export function printEquipe(pessoas: import('./reports/analiseEquipe').Pessoa[], m: RelatorioMeta): Promise<boolean> {
  return imprimirRelatorio(`Equipe - ${m.loja} - ${m.periodoLabel}`, RELATORIO_STYLES + ESTILO_COMPLETO, buildEquipeHtml(pessoas, m));
}
export function printPessoa(p: import('./reports/analiseEquipe').Pessoa, linha: import('./reports/analiseEquipe').EventoLinha[], m: RelatorioMeta): Promise<boolean> {
  return imprimirRelatorio(`${p.nome} - ${m.loja} - ${m.periodoLabel}`, RELATORIO_STYLES + ESTILO_COMPLETO, buildPessoaHtml(p, linha, m));
}

export function printTabela(t: Parameters<typeof buildTabelaHtml>[0], m: RelatorioMeta): Promise<boolean> {
  return imprimirRelatorio(`${t.titulo} - ${m.loja} - ${m.periodoLabel}`, RELATORIO_STYLES, buildTabelaHtml(t, m));
}

// Relatório de fechamento de caixa ("POSIÇÃO DO CAIXA") — pedido do Ramon, 2026-09-29: sai sozinho ao fechar
// o turno, com tudo que aconteceu no caixa (dinheiro, cartão, PIX...). Texto em colunas, sem valor fiscal.
export function buildCashClosingText(opts: {
  storeName: string;
  operador: string;
  abertoEm: Date;
  fechadoEm: Date;
  fundo: number;
  formas: { label: string; total: number }[];
  cartoes: { label: string; total: number }[];
  sangria: number;
  suprimento: number;
  dinheiroEsperado: number;
  dinheiroContado: number | null;
  diferenca: number | null;
  /** Contas pagas, total e ticket médio do turno (pedido do Ramon, 03/10) — ausente em app/RPC antigos. */
  vendas?: { contas: number; total: number; ticketMedio: number | null } | null;
  /** Taxa de serviço das contas do turno (30/09, pedido do Ramon) — ausente em app/RPC antigos. */
  taxaServico?: { quantidade: number; total: number } | null;
  /** Taxas de valor fixo lançadas como item (rolha, troca...) — migration 139. */
  outrasTaxas?: { label: string; quantidade: number; total: number }[];
  /** Fechamento destrinchado (migration 173, pedido do Joaquim 08/10): faturamento, cortesia, cancelamentos, contas e produtos. */
  detalhe?: DetalheFechamento | null;
  /** Reimpressão: data/hora em que foi reimpresso (aparece no cabeçalho). */
  reimpressoEm?: Date | null;
  paperWidthMm?: number | null;
}): string {
  // 20/10/2026 ("a fonte do fechamento do caixa está bem pequenininha"): diagramado em no máximo 32 colunas, a impressora pelo
  // driver do Windows aumenta a letra para caber a linha mais longa (print-engine.js, printViaUsb).
  const W = Math.min(colunasDoPapel(opts.paperWidthMm), 32);
  const dupla = '='.repeat(W);
  const simples = '-'.repeat(W);
  const dh = (d: Date) => `${d.toLocaleDateString('pt-BR')} ${d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`;
  const linha = (rotulo: string, valor: number) => esqDir(rotulo, formatBRL(valor), W);
  const lines: string[] = [dupla];
  wrapLine(opts.storeName.toUpperCase(), W).forEach((t) => lines.push(centralizar(t, W)));
  lines.push(centralizar('POSICAO DO CAIXA', W), dupla);
  wrapLine(`Operador: ${opts.operador}`, W).forEach((t) => lines.push(t));
  lines.push(`Aberto:  ${dh(opts.abertoEm)}`, `Fechado: ${dh(opts.fechadoEm)}`);
  if (opts.reimpressoEm) lines.push(`REIMPRESSAO ${dh(opts.reimpressoEm)}`);
  lines.push(simples);

  const totalVendas = opts.formas.reduce((s, f) => s + f.total, 0);
  lines.push('*** Resumo do Caixa ***', linha('Fundo de Caixa', opts.fundo));
  opts.formas.forEach((f) => lines.push(linha(f.label, f.total)));
  lines.push(linha('TOTAL', opts.fundo + totalVendas), simples);

  lines.push('*** Vendas do Dia ***');
  if (opts.formas.length === 0) lines.push('Nenhuma venda no turno.');
  opts.formas.forEach((f) => lines.push(linha(f.label, f.total)));
  lines.push(linha('TOTAL', totalVendas), simples);

  const dt = opts.detalhe;
  if (dt && dt.cortesia.total > 0.005) {
    const motivos = dt.cortesia.porMotivo ?? [];
    if (motivos.length > 1 || (motivos.length === 1 && motivos[0].motivo !== 'CORTESIA')) {
      // 214: separa Cortesia / Consumo socios (pedido da Taise). Impressora termica: sem acento.
      motivos.forEach((m) => lines.push(esqDir(`${semAcentoMotivo(getCourtesyReasonLabel(m.motivo))} (${m.contas} conta${m.contas === 1 ? '' : 's'})`, formatBRL(m.total), W)));
      // Consumo por socio (nome digitado na hora).
      (dt.cortesia.porSocio ?? []).forEach((s) => lines.push(esqDir(`  ${semAcentoMotivo(s.socio)} (${s.contas})`, formatBRL(s.total), W)));
      wrapLine('Cortesia/Socios NAO entram no faturamento.', W).forEach((t) => lines.push(t));
      lines.push(simples);
    } else {
      lines.push(esqDir(`Cortesia (${dt.cortesia.contas} conta${dt.cortesia.contas === 1 ? '' : 's'})`, formatBRL(dt.cortesia.total), W), 'Cortesia NAO entra no faturamento.', simples);
    }
    // Quem liberou a cortesia (gerente/dono, ticket 04): so aparece quando o app novo gravou.
    const liberadores = dt.cortesia.porLiberador ?? [];
    if (liberadores.length > 0) {
      lines.pop(); // tira a linha simples para a lista de quem liberou ficar junto da cortesia
      lines.push('Liberada por:');
      liberadores.forEach((l) => lines.push(esqDir(`  ${semAcentoMotivo(l.autorizadoPor)} (${l.contas})`, formatBRL(l.total), W)));
      lines.push(simples);
    }
  }

  // Descontos liberados pelo gerente (ticket 04): por motivo e por quem liberou. Ja estao fora do faturamento (as formas somam o liquido).
  const dg = dt?.descontoGerente;
  if (dg && dg.total > 0.005) {
    lines.push('*** Descontos ***');
    dg.porMotivo.forEach((m) => {
      lines.push(esqDir(`${semAcentoMotivo(rotuloMotivoDesconto(m.motivo))} (${m.contas} conta${m.contas === 1 ? '' : 's'})`, formatBRL(m.total), W));
      if (m.motivo === 'SOCIO') dg.porSocio.forEach((s) => lines.push(esqDir(`  ${semAcentoMotivo(s.socio)} (${s.contas})`, formatBRL(s.total), W)));
      dg.liberacoes.filter((l) => l.motivo === m.motivo).forEach((l) => lines.push(esqDir(`  Liberou: ${semAcentoMotivo(l.autorizadoPor)}`, formatBRL(l.total), W)));
    });
    lines.push(esqDir(`TOTAL (${dg.contas} conta${dg.contas === 1 ? '' : 's'})`, formatBRL(dg.total), W));
    wrapLine('Desconto NAO entra no faturamento.', W).forEach((t) => lines.push(t));
    lines.push(simples);
  }

  if (opts.vendas) {
    lines.push('*** Resumo de Vendas ***', esqDir('Contas pagas', String(opts.vendas.contas), W), linha('Total vendido', opts.vendas.total));
    lines.push(opts.vendas.ticketMedio != null ? linha('Ticket medio', opts.vendas.ticketMedio) : esqDir('Ticket medio', '-', W), simples);
  }

  if (dt) {
    // A conta fecha: itens - descontos (cupom e gerente) + taxa + outras taxas + pago a mais - cortesia = total faturado.
    lines.push('*** Faturamento ***', esqDir(`Itens vendidos (${dt.qtdItens})`, formatBRL(dt.itens), W));
    if (dt.desconto > 0.005) lines.push(linha('(-) Descontos/cupons', -dt.desconto));
    if ((dt.descontoGerente?.total ?? 0) > 0.005) lines.push(linha('(-) Descontos liberados', -(dt.descontoGerente?.total ?? 0)));
    lines.push(esqDir(`(+) Taxa de servico (${dt.taxaQtd})`, formatBRL(dt.taxa), W));
    if (dt.outras > 0.005) lines.push(linha('(+) Outras taxas', dt.outras));
    if (dt.excesso > 0.005) lines.push(linha('(+) Pago a mais (gorjeta)', dt.excesso));
    if (dt.cortesiaParcial > 0.005) lines.push(linha('(-) Cortesia em conta paga', -dt.cortesiaParcial));
    lines.push(linha('= Total faturado', dt.faturado));
    if (dt.funcionarios.qtd > 0) lines.push(esqDir(`  Consumo funcionarios (${dt.funcionarios.qtd})`, formatBRL(dt.funcionarios.total), W));
    lines.push(simples);
  }

  if (opts.cartoes.length > 0) {
    lines.push('*** Resumo dos Cartoes ***');
    opts.cartoes.forEach((c) => lines.push(linha(c.label, c.total)));
    lines.push(linha('TOTAL', opts.cartoes.reduce((s, c) => s + c.total, 0)), simples);
  }

  if (opts.taxaServico) {
    // Igual ao fechamento do sistema antigo: quantidade de contas com taxa e o total (repasse, não receita).
    const qtd = String(opts.taxaServico.quantidade);
    const valor = formatBRL(opts.taxaServico.total);
    lines.push('*** Taxa de Servico ***', esqDir('Taxa de Servico', `${qtd}   ${valor}`, W), simples);
  }

  // Outras taxas lançadas como item pelo caixa (rolha, troca, frete — migration 139).
  if (opts.outrasTaxas && opts.outrasTaxas.length > 0) {
    lines.push('*** Outras Taxas ***');
    opts.outrasTaxas.forEach((t) => {
      wrapLine(t.label, W).forEach((l, i, arr) => {
        if (i < arr.length - 1) lines.push(l);
        else lines.push(esqDir(l, `${t.quantidade}   ${formatBRL(t.total)}`, W));
      });
    });
    lines.push(simples);
  }

  if (opts.sangria || opts.suprimento) {
    lines.push('*** Movimentos de Caixa ***');
    if (opts.sangria) lines.push(linha('Sangria', -Math.abs(opts.sangria)));
    if (opts.suprimento) lines.push(linha('Suprimento', opts.suprimento));
    lines.push(simples);
  }

  if (dt && (dt.cancelados.qtd > 0 || dt.zeradas > 0 || dt.estornadas.qtd > 0)) {
    lines.push('*** Cancelamentos ***');
    if (dt.cancelados.qtd > 0) lines.push(esqDir(`Itens cancelados (${dt.cancelados.qtd})`, formatBRL(dt.cancelados.total), W));
    if (dt.zeradas > 0) lines.push(esqDir('Contas fechadas em zero', String(dt.zeradas), W));
    if (dt.estornadas.qtd > 0) lines.push(esqDir(`Vendas estornadas (${dt.estornadas.qtd})`, formatBRL(dt.estornadas.total), W));
    lines.push('Nada disso entra no faturamento.', simples);
  }

  if (dt && dt.movimentos.length > 0) {
    lines.push('*** Sangrias e suprimentos ***');
    dt.movimentos.forEach((m) => {
      const h = new Date(m.quando).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
      lines.push(linha(`${h} ${m.tipo === 'sangria' ? 'Sangria' : 'Suprimento'}`, m.tipo === 'sangria' ? -Math.abs(m.valor) : m.valor));
      if (m.motivo) wrapLine(`  ${m.motivo}`, W).forEach((t) => lines.push(t));
    });
    lines.push(simples);
  }

  lines.push('*** Conferencia ***', linha('Dinheiro no caixa', opts.dinheiroEsperado));
  if (opts.dinheiroContado !== null) lines.push(linha('Dinheiro contado', opts.dinheiroContado));
  if (opts.diferenca !== null) lines.push(linha('Diferença', opts.diferenca));
  // 20/10/2026 (Claudia/Ramon, Sertão): "Contas do turno" e "Produtos vendidos" (08/10) gastavam papel demais no fechamento e
  // saíram do papel; continuam no sistema (Caixa > turnos e relatórios).
  lines.push(dupla, centralizar('SEM VALOR FISCAL', W), '\n\n\n');
  return lines.join('\n');
}

export interface DetalheFechamento {
  itens: number; qtdItens: number; desconto: number;
  /** Desconto liberado pelo gerente (ticket 04 do desconto-gerente): por motivo, por quem liberou e por sócio. Ausente em app/RPC antigos. */
  descontoGerente?: import('./caixaResumo').DescontosDoTurno;
  taxa: number; taxaQtd: number; outras: number; excesso: number;
  cortesiaParcial: number; faturado: number;
  cortesia: { total: number; contas: number; porMotivo?: { motivo: string; total: number; contas: number }[]; porSocio?: { socio: string; total: number; contas: number }[]; porLiberador?: { autorizadoPor: string; total: number; contas: number }[] };
  cancelados: { qtd: number; total: number }; zeradas: number; estornadas: { qtd: number; total: number };
  funcionarios: { qtd: number; total: number };
  movimentos: { tipo: 'sangria' | 'suprimento'; valor: number; motivo: string | null; quando: string }[];
  contas: { quando: string; mesa: string | null; tipo: 'mesa' | 'balcao'; funcionario?: string | null; itens: number; desconto: number; descontoGerente?: number; taxa: number; outras: number; excesso: number; cortesia: number; recebido: number; cancelado: number; estornada: boolean; formas: { method: string }[] }[];
  produtos: { nome: string; categoria: string; quantidade: number; total: number }[];
}

const rotuloFormaCurta = (m: string): string =>
  ({ CASH: 'Din', PIX: 'Pix', CREDIT: 'Cred', DEBIT: 'Deb', COURTESY: 'Cort', VOUCHER: 'Vouc' } as Record<string, string>)[m] ?? m.slice(0, 4);
