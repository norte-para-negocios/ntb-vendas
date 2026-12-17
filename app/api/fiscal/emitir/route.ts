import { mensagemBloqueioFiscal } from '@/lib/bloqueioAmbiente';
import { normalizarNcm } from '@/lib/fiscal/ncm';
import { NextRequest, NextResponse, after } from 'next/server';
import { createHash } from 'crypto';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import {
  carregarConfigFiscalDaLoja,
  carregarMetadadosCertificadoDaLoja,
  extrairCertificadoDaLoja,
} from '@/lib/fiscal/carregarCredenciaisFiscaisDaLoja';
import { montarXmlNota, ItemNota, PagamentoNota, MontarXmlParams } from '@/lib/fiscal/xml';
import { assinarXmlNota } from '@/lib/fiscal/assinatura';
import {
  montarQrCode,
  montarQrCodeOffline,
  extrairDigestValue,
  inserirSuplNoXmlAssinado,
} from '@/lib/fiscal/qrcode';
import { transmitirNota, resolverEndpointsNfceConsulta, ehSefazIndisponivel, consultarSituacaoChave } from '@/lib/fiscal/soap';
import { montarNfeProc } from '@/lib/fiscal/pdf';
import { gerarPdfContingencia } from '@/lib/fiscal/pdfContingencia';
import { itensDaVenda, montarParamsDaVenda, type ItemVenda, type ProdutoTaxaVenda } from '@/lib/fiscal/paramsDaVenda';
import { descontoDaNota } from '@/lib/fiscal/descontoDaNota';
import { descontoDoPedido } from '@/lib/descontoConta';
import { montarPayloadIncluirNfce } from '@/lib/omie/nota-fiscal';
import { interpretarErroEnvioNfce } from '@/lib/omieEnvio';
import { enviarNfceAutorizadaAoOmie, registrarEnvioOmie } from '@/lib/omieEnvioServidor';
import { salvarNotaAutorizada } from '@/lib/fiscal/salvarNotaAutorizada';
import { chaveDaVendaResolvida, ordenarPedidosDaVenda, type PedidoDaVenda } from '@/lib/fiscal/chaveVenda';

// O pipeline completo (download+parse de certificado, XML, assinatura,
// SOAP até 30s pra SEFAZ, geração de PDF) pode passar do limite padrão de
// function serverless (10-15s) — se a function fosse morta DEPOIS da
// autorização (documento real já existe na SEFAZ) mas ANTES do insert em
// fiscal_notas, o documento ficaria sem NENHUM rastro no sistema (pior que
// qualquer falha da Fase 2, que pelo menos grava a linha). 60s dá folga
// real sobre o pior caso (30s de soap.ts + margem).
export const maxDuration = 60;

interface RequestBody {
  orderId?: string;
  tableId?: string;
  // Só usado pra NF-e (modelo 55) — captura opcional na UI (Task 17: modal de
  // fechar mesa/balcão, só quando modelo_emissao_automatica === 'nfe').
  // Ausente/vazio em modelo 55 não é mais um erro genérico: ver a checagem
  // logo antes da FASE 1 abaixo, que grava 'pendente' em vez de lançar.
  destinatario?: { cpfCnpj: string; nome: string };
  // Nota fiscal individualizada por pessoa (migration 055, pedido real da
  // reunião 2026-08-25): quando presentes, restringe a emissão a SÓ esses
  // itens (em vez do pedido inteiro) e identifica a nota como sendo dessa
  // pessoa — permite mais de uma nota autorizada pro mesmo pedido (ver
  // fiscal_notas_unico_por_pessoa). Ausentes = comportamento de sempre
  // (emite o pedido inteiro, sem pessoa_identificador).
  itemIds?: string[];
  pessoaNome?: string;
}

// Orquestra a emissão fiscal (NFC-e/NF-e) de um pedido fechado — chamado
// fire-and-forget por closeTableSession/closeCounterOrder (Task 14), depois
// que o pedido JÁ fechou de verdade. Mesmo princípio de sempre neste projeto
// (ver app/api/integracao/ordem-producao/route.ts): esta rota nunca pode
// impedir o fechamento nem propagar uma exceção não tratada — toda saída,
// inclusive falha total, resolve num JSON (o handler externo abaixo garante
// isso mesmo se algo neste arquivo tiver um bug).
//
// ─── Por que duas fases de erro, não uma só ───────────────────────────────
// A partir do momento em que transmitirNota() devolve cStat === '100', um
// documento fiscal REAL e juridicamente válido passou a existir na SEFAZ,
// com chave de acesso e protocolo definitivos — isso é verdade
// independente de qualquer coisa que aconteça depois (gerar o PDF, subir
// pro Storage). Por isso o pipeline é dividido em duas fases com
// try/catch SEPARADOS:
//
//   FASE 1 (numeração → XML → assinatura → QR → transmissão): nenhum
//   documento existe até o fim dela. Qualquer erro aqui — exceção ou
//   cStat != '100' — é seguro registrar como 'erro'/'rejeitada': uma
//   reemissão futura vai pegar um número novo, sem risco de duplicar nada
//   na SEFAZ.
//
//   FASE 2 (montar nfeProc → gerar PDF → subir XML+PDF pro Storage): já
//   existe um documento autorizado. Um erro aqui (bug de biblioteca,
//   Storage fora do ar, DANFE de NF-e sem endereço do destinatário — ver
//   limitação conhecida abaixo) NUNCA pode fazer a linha cair como 'erro',
//   porque isso levaria uma reemissão futura a gerar um SEGUNDO documento
//   autorizado pro mesmo pedido (número duplicado = problema real de
//   compliance perante a SEFAZ). A linha sempre grava 'autorizada' com os
//   dados reais da nota; só xml_path/pdf_path ficam null, e o motivo do
//   problema de pós-processamento fica visível em motivo_erro.
//
// ─── Limitação conhecida, revista no Task 18 (não é bug, não corrigir aqui) ─
// DestinatarioNota (modelo 55) só tem {cpfCnpj, nome} — sem endereço real do
// cliente. Achado ao validar de verdade contra a SEFAZ-BA: a AUSÊNCIA de
// <enderDest> não é só um problema de geração de PDF (como se pensava antes
// do Task 18) — a própria SEFAZ-BA REJEITA a transmissão (cStat=719 "NF-e
// sem a identificação do destinatario") sem esse grupo. Por isso
// lib/fiscal/xml.ts agora sempre preenche <enderDest> com o endereço do
// EMITENTE como placeholder fictício (nunca inventa um endereço novo, nem
// deixa o campo ausente) — resolve tanto a rejeição da SEFAZ quanto o motivo
// original desta nota (DANFE por biblioteca externa lendo
// dest.enderDest.xLgr sem checagem). Capturar o endereço REAL do
// destinatário continua fora de escopo (trabalho de task futura); o que
// mudou é que a Fase 1 (transmissão) não depende mais disso.
// Trava por venda (05/10/2026): a guarda de idempotência de `emitirNotaFiscal` é "consulta e depois grava", e entre as
// duas passa a ida à SEFAZ (segundos). Dois pedidos da MESMA venda em até ~2 s (mesa fechada duas vezes: dois caixas,
// duplo toque, reenvio) passavam os dois pela consulta e saíam duas NFC-e autorizadas (notas 140 e 141 do Sertão, R$ 331,54;
// antes, 74 e 75 em 03/10). Aqui o segundo pedido espera o primeiro terminar e então cai na guarda ("Nota já existe").
// Vale por processo do servidor (o app roda num processo só por ambiente); chave inclui pessoa/itens para não travar
// notas por pessoa de uma mesma mesa.
const emissoesEmAndamento = new Map<string, Promise<unknown>>();

async function chaveDaVenda(request: NextRequest): Promise<string | null> {
  const b = (await request.clone().json().catch(() => null)) as RequestBody | null;
  if (!b || (!b.orderId && !b.tableId)) return null;
  const itens = Array.isArray((b as { itemIds?: unknown }).itemIds) ? ((b as { itemIds: string[] }).itemIds).slice().sort().join(',') : '';
  return [b.tableId ?? '', b.orderId ?? '', (b as { pessoaNome?: string }).pessoaNome?.trim() ?? '', itens].join('|');
}

export async function POST(request: NextRequest) {
  // 1ª barreira: trava em memória pelo corpo da requisição (mesmo processo). A trava do BANCO é pega dentro de
  // emitirNotaFiscal, DEPOIS de resolver os pedidos da venda (lib/fiscal/chaveVenda.ts): assim {tableId} e {orderId}
  // da mesma venda disputam a mesma trava.
  const chave = await chaveDaVenda(request);
  let liberar: () => void = () => {};
  let cauda: Promise<unknown> | null = null;
  if (chave) {
    const anterior = emissoesEmAndamento.get(chave) ?? Promise.resolve();
    const minha = new Promise<void>((r) => { liberar = r; });
    cauda = anterior.then(() => minha);
    emissoesEmAndamento.set(chave, cauda);
    await anterior;
  }
  const travaDoBanco: TravaDoBanco = { chave: null };
  try {
    return await emitirNotaFiscal(request, travaDoBanco);
  } catch (e) {
    // Rede de segurança final: nenhum bug de código nesta rota pode virar
    // um 500 não tratado (constraint do Task 13) — sempre volta JSON.
    console.error('Emissão fiscal: falha não tratada na rota:', e);
    return NextResponse.json({ ok: false, reason: e instanceof Error ? e.message : 'Erro desconhecido' });
  } finally {
    if (travaDoBanco.chave) { try { await getSupabaseAdmin().rpc('liberar_trava_emissao', { p_chave: travaDoBanco.chave }); } catch { /* expira sozinha em 5 min */ } }
    liberar();
    if (chave && emissoesEmAndamento.get(chave) === cauda) emissoesEmAndamento.delete(chave);
  }
}

type TravaDoBanco = { chave: string | null };

// Trava no BANCO (migration 167), por VENDA resolvida: vale para qualquer processo/reinício. Devolve false se outra
// emissão da mesma venda está em andamento. Se a função não existe (banco sem a 167) ou falha, segue só com a trava em
// memória — nunca deixa de emitir por falha de infraestrutura (o índice único da 192 continua de backstop).
async function adquirirTravaDaVenda(trava: TravaDoBanco, chave: string | null): Promise<boolean> {
  if (!chave) return true;
  try {
    const { data: ganhou, error } = await getSupabaseAdmin().rpc('adquirir_trava_emissao', { p_chave: chave });
    if (error) { console.error('Emissão fiscal: trava do banco indisponível (segue com a trava em memória):', error.message); return true; }
    if (ganhou === false) return false;
    trava.chave = chave;
    return true;
  } catch (e) {
    console.error('Emissão fiscal: falha ao pegar a trava do banco:', e);
    return true;
  }
}

// Contingência offline NFC-e (tpEmis=9) — SÓ modelo 65. NF-e (modelo 55)
// usa mecanismos de contingência totalmente diferentes (FS-DA, EPEC) que
// este codebase não implementa; os dois pontos de chamada abaixo gateiam
// explicitamente em `modelo === '65'`. Chamada SÓ pelos caminhos em que a
// SEFAZ não analisou o documento na Fase 1 (exceção de transporte, ou
// resposta indicando indisponibilidade — ver `ehSefazIndisponivel`).
// Remonta o MESMO documento que estava sendo transmitido, agora declarando
// `tpEmis: 9` (o que muda a chave de acesso — o dígito de tpEmis entra no
// cálculo, ver montarChaveAcesso), assina, gera o cupom de contingência
// (sem protocolo, porque não existe protocolo ainda) e grava a linha como
// 'contingencia'. A retransmissão em background (Task 7) reenvia
// `xml_contingencia` tal e qual e promove a linha pra 'autorizada'.
//
// Invariante importante: esta função NUNCA consome numeração nova — reusa o
// número que a tentativa online já tinha consumido (`paramsXml.numero`), do
// contrário cada falha de rede queimaria dois números fiscais.
async function emitirEmContingencia(params: {
  admin: ReturnType<typeof getSupabaseAdmin>;
  storeId: string;
  nomeLoja: string;
  serie: number;
  // Exatamente os parâmetros já usados na tentativa online — spread com
  // tpEmis:9, nunca remontados a partir dos itens crus.
  paramsXml: MontarXmlParams;
  itensXml: ItemNota[];
  itensValidos: { id: string }[];
  notaBase: Record<string, unknown>;
  certificado: { certPem: string; keyPem: string; certComCadeia: string };
  // Motivo real da queda (mensagem da exceção de rede ou "HTTP nnn sem
  // cStat") — gravado em motivo_erro pra o lojista/suporte saber POR QUE
  // esta venda saiu em contingência, sem precisar caçar log.
  motivoOriginal: string;
  // XML assinado da tentativa online (se chegou a ser transmitida). Guardado para a retransmissão consultar a chave
  // online antes de reenviar: timeout não quer dizer que a SEFAZ não autorizou (incidente Sertão out/2026, ver 184).
  xmlOnline?: string | null;
}): Promise<NextResponse> {
  const { admin, storeId, nomeLoja, serie, paramsXml, itensXml, itensValidos, notaBase, certificado, motivoOriginal } =
    params;
  const numero = paramsXml.numero;

  try {
    const montado = montarXmlNota({ ...paramsXml, tpEmis: 9 });
    let xmlAssinado = assinarXmlNota(montado.xml, montado.infNFeId, certificado.certPem, certificado.keyPem);

    // QR Code (só NFC-e) — obrigatório TAMBÉM em contingência: <infNFeSupl>
    // é exigido pro modelo 65 em qualquer tpEmis. Mesma busca de CSC/CSCID e
    // mesmas URLs por ambiente do caminho online (passo 9 desta rota), mas
    // com a fórmula OFF-LINE (montarQrCodeOffline): a fórmula online num
    // documento tpEmis=9 geraria um QR errado.
    // `qrCode` guardado à parte pro cupom impresso (só o `supl` XML entra
    // no documento transmissível/retransmissível) — mesmo raciocínio do
    // caminho online, onde o QR também vai pro PDF além do XML.
    let qrCodeParaCupom: string | undefined;
    if (paramsXml.modelo === '65') {
      const { data: fiscalSecret } = await admin
        .from('store_fiscal_config_secrets')
        .select('csc_homologacao, cscid_homologacao, csc_producao, cscid_producao')
        .eq('store_id', storeId)
        .maybeSingle();
      const csc = paramsXml.ambiente === 'homologacao' ? fiscalSecret?.csc_homologacao : fiscalSecret?.csc_producao;
      const idCsc =
        paramsXml.ambiente === 'homologacao' ? fiscalSecret?.cscid_homologacao : fiscalSecret?.cscid_producao;
      if (!csc || !idCsc) throw new Error('CSC/CSCID não configurado pro ambiente atual da loja.');

      const { urlQrCode, urlChave } = resolverEndpointsNfceConsulta(paramsXml.ambiente);

      const { qrCode, supl } = montarQrCodeOffline({
        chave: montado.chave,
        tpAmb: paramsXml.ambiente === 'homologacao' ? 2 : 1,
        idCsc,
        csc,
        urlQrCode,
        urlChave,
        dhEmi: montado.dhEmi,
        vNF: montado.valorTotalComTaxa,
        digVal: extrairDigestValue(xmlAssinado),
      });
      xmlAssinado = inserirSuplNoXmlAssinado(xmlAssinado, supl);
      qrCodeParaCupom = qrCode;
    }

    const emitente = paramsXml.emitente;
    const endereco = [
      [emitente.logradouro, emitente.numero].filter(Boolean).join(', '),
      emitente.bairro,
      [emitente.municipio, emitente.uf].filter(Boolean).join('/'),
    ]
      .filter(Boolean)
      .join(' - ');

    const pdfVia1 = await gerarPdfContingencia({
      storeName: nomeLoja,
      cnpj: emitente.cnpj,
      endereco: endereco || undefined,
      chave: montado.chave,
      dataHora: new Date(),
      itens: itensXml.map((i) => ({
        descricao: i.xProd,
        quantidade: i.qCom,
        valorUnitario: i.vUnCom,
        valorTotal: i.qCom * i.vUnCom,
      })),
      valorTotal: montado.valorTotalComTaxa,
      via: 1,
      qrCode: qrCodeParaCupom,
    });

    // Mesmo bucket e mesmo padrão de caminho da nota normal
    // (lib/fiscal/salvarNotaAutorizada.ts), com sufixo próprio: quando a
    // retransmissão autorizar esta nota, ela sobe `${chave}.pdf` ao lado —
    // os dois artefatos coexistem sem um sobrescrever o outro. Sem
    // `upsert` (idem salvarNotaAutorizada): a chave já embute o número
    // fiscal, que é único por tentativa.
    const caminhoPdf = `${storeId}/${montado.chave}-contingencia.pdf`;
    const upload = await admin.storage
      .from('fiscal-documentos')
      .upload(caminhoPdf, pdfVia1, { contentType: 'application/pdf' });
    if (upload.error) throw upload.error;

    const { data: notaSalva, error: insertErr } = await admin
      .from('fiscal_notas')
      .insert({
        ...notaBase,
        valor_total: montado.valorTotalComTaxa,
        status: 'contingencia',
        chave_acesso: montado.chave,
        numero,
        serie,
        xml_contingencia: xmlAssinado,
        xml_online_tentativa: params.xmlOnline ?? null,
        pdf_path: caminhoPdf,
        motivo_erro: motivoOriginal,
      })
      .select('id')
      .single();

    if (insertErr || !notaSalva) {
      console.error(
        `emitirEmContingencia: cupom gerado (chave=${montado.chave}) mas falha ao gravar fiscal_notas:`,
        insertErr,
      );
      return NextResponse.json({ ok: false, reason: 'Falha ao gravar nota em contingência' });
    }

    // Marca os itens como faturados por ESTA nota — mesmo motivo do caminho
    // autorizado (migration 055: impedir que o fechamento final da mesa
    // cobre de novo o que já saiu numa nota) e também o que a retransmissão
    // (Task 7) usa pra reencontrar os itens da nota quando ela for
    // promovida a 'autorizada'. Falha aqui não desfaz a contingência.
    if (itensValidos.length) {
      const { error: marcarErr } = await admin
        .from('order_items')
        .update({ fiscal_nota_id: notaSalva.id })
        .in('id', itensValidos.map((i) => i.id));
      if (marcarErr) {
        console.error(
          `emitirEmContingencia: nota em contingência gravada (id=${notaSalva.id}) mas falha ao marcar order_items.fiscal_nota_id:`,
          marcarErr,
        );
      }
    }

    return NextResponse.json({ ok: true, contingencia: true, chave: montado.chave, motivo: motivoOriginal });
  } catch (e) {
    // A contingência em si falhou (assinatura, PDF, Storage) — não há cupom
    // nenhum pra entregar, então a venda vira 'erro' como sempre foi. Nada
    // aqui toca a SEFAZ, então não há risco de documento órfão.
    const mensagemErro = e instanceof Error ? e.message : 'Erro desconhecido';
    console.error('emitirEmContingencia falhou:', e);
    const { error: insertErr } = await admin.from('fiscal_notas').insert({
      ...notaBase,
      status: 'erro',
      motivo_erro: `Falha ao emitir em contingência (${motivoOriginal}): ${mensagemErro}`,
    });
    if (insertErr) console.error('emitirEmContingencia: falha ao gravar fiscal_notas (erro):', insertErr);
    return NextResponse.json({ ok: false, reason: mensagemErro });
  }
}

async function emitirNotaFiscal(request: NextRequest, travaDoBanco: TravaDoBanco): Promise<NextResponse> {
  const body = (await request.json().catch(() => null)) as RequestBody | null;
  if (!body?.orderId && !body?.tableId) {
    return NextResponse.json({ skipped: true, reason: 'orderId ou tableId ausente' });
  }

  const admin = getSupabaseAdmin(request.headers.get('x-ntb-actor'));

  // 1. Resolve store_id e os itens da venda.
  let storeId: string | null = null;
  let orderIds: string[] = [];
  // Pedidos da venda com created_at, em ordem estável (ordenarPedidosDaVenda) — o primeiro é a âncora e a chave da trava.
  let pedidosDaVenda: PedidoDaVenda[] = [];
  // Task 4 (2026-08-23, resolução backlog pendente): payment_details da
  // order-âncora (a mesma usada como âncora de idempotência logo abaixo),
  // buscado junto pra checar o opt-out por venda sem uma query extra.
  let paymentDetailsAncora: Record<string, unknown> | null = null;

  if (body.orderId) {
    const { data: order } = await admin
      .from('orders')
      .select('id, store_id, payment_details, created_at')
      .eq('id', body.orderId)
      .maybeSingle();
    if (order) {
      storeId = order.store_id;
      orderIds = [order.id];
      pedidosDaVenda = [{ id: order.id, created_at: String(order.created_at) }];
      paymentDetailsAncora = order.payment_details as Record<string, unknown> | null;
    }
  } else if (body.tableId) {
    // Nota por pessoa (migration 055): emitida NO MEIO do serviço, com a
    // mesa ainda aberta de propósito (esse é o ponto da feature — "emitir
    // já, mesmo a mesa continuando aberta pros outros") — o pedido ainda
    // não está `status='delivered'` nesse momento. Achado real testando ao
    // vivo: a checagem original (`status='delivered'` + janela de 5min,
    // pensada só pro caminho automático disparado por
    // closeTableSession/closeCounterOrder LOGO DEPOIS do fechamento) fazia
    // esta query nunca achar nada em qualquer emissão individual
    // mid-serviço, sempre voltando "Pedido(s) não encontrado(s)". Com
    // itemIds presente, ignora status/janela — só o pedido aberto da mesa
    // interessa, resolvido do mesmo jeito que create_order_secure reaproveita
    // um pending existente.
    //
    // Mesma janela de 5 min de app/api/integracao/ordem-producao/route.ts
    // pro caminho AUTOMÁTICO (sem itemIds) — evita pegar pedidos de uma
    // sessão anterior da mesma mesa. `.order('created_at')` é NECESSÁRIO
    // (não só estético): `orderIds[0]` vira a "âncora" que identifica esta
    // venda especificamente (ver notaBase abaixo) — sem ordenação
    // explícita, a ordem devolvida pelo Postgres não é garantida estável
    // entre duas execuções da mesma query, o que quebraria a checagem de
    // idempotência (duas chamadas pra a MESMA sessão de fechamento
    // poderiam resolver âncoras diferentes e não se reconhecerem como a
    // mesma venda).
    let queryOrders = admin.from('orders').select('id, store_id, payment_details, updated_at, created_at').eq('table_id', body.tableId);
    if (body.itemIds?.length) {
      // Revisão 02/11: com itemIds (nota por pessoa), só os pedidos que contêm esses itens. Antes pegava todo pedido
      // não cancelado da mesa, inclusive de sessões antigas já fechadas: a âncora virava o pedido mais antigo da mesa
      // e a 2ª "Pessoa 1" da mesma mesa batia na nota antiga ("já existe").
      const { data: itensDaNota } = await admin.from('order_items').select('order_id').in('id', body.itemIds);
      const pedidosDosItens = [...new Set((itensDaNota ?? []).map((i: any) => i.order_id).filter(Boolean))];
      queryOrders = queryOrders.neq('status', 'canceled').in('id', pedidosDosItens.length ? pedidosDosItens : ['00000000-0000-0000-0000-000000000000']);
    } else {
      queryOrders = queryOrders.eq('status', 'delivered').gte('updated_at', new Date(Date.now() - 5 * 60 * 1000).toISOString());
    }
    const { data: ordersJanela } = await queryOrders.order('created_at', { ascending: true });
    // Mesa fechada duas vezes em <5 min: a janela pegava também o pedido do
    // fechamento anterior e a âncora (orders[0]) virava a venda velha,
    // fazendo a nota nova ser tratada como duplicata. O mesmo fechamento
    // grava todos os pedidos juntos, então só vale o que está a <=30s do
    // mais recente.
    const orders = body.itemIds?.length || !ordersJanela?.length
      ? ordersJanela
      : (() => {
          const maisRecente = Math.max(...ordersJanela.map((o: any) => new Date(o.updated_at).getTime()));
          return ordersJanela.filter((o: any) => new Date(o.updated_at).getTime() >= maisRecente - 30000);
        })();
    if (orders?.length) {
      // Mesma ordem do .order('created_at') acima, com desempate por id: a âncora não muda entre duas execuções.
      const ordenados = ordenarPedidosDaVenda(orders.map((o: any) => ({ ...o, created_at: String(o.created_at) })));
      storeId = ordenados[0].store_id;
      orderIds = ordenados.map((o) => o.id);
      pedidosDaVenda = ordenados.map((o) => ({ id: o.id, created_at: o.created_at }));
      // close_table_orders_secure grava o MESMO payment_details em todas as
      // orders da mesa fechada junto (ver migration 021) — a âncora
      // (orders[0], mesmo critério de sempre) já basta, não precisa reler
      // as outras.
      paymentDetailsAncora = ordenados[0].payment_details as Record<string, unknown> | null;
    }
  }

  if (!storeId || !orderIds.length) {
    return NextResponse.json({ skipped: true, reason: 'Pedido(s) não encontrado(s)' });
  }

  // Task 4 (2026-08-23, resolução backlog pendente): opt-out por venda,
  // sobre o default por loja (`modelo_emissao_automatica`, checado mais
  // abaixo). Checado ANTES de qualquer coisa — antes até da guarda de
  // idempotência e da leitura de config fiscal da loja — porque um `false`
  // aqui não é falha nem precisa consultar mais nada pra decidir sair.
  // Não é erro: um lojista optando por não emitir por um motivo legítimo
  // (cortesia interna, loja sem módulo fiscal contratado emitindo por
  // fora, contingência SEFAZ) é um resultado normal, do mesmo jeito que os
  // outros early-exits `skipped: true` deste arquivo — NUNCA grava linha
  // em fiscal_notas. Ausência da chave (toda venda fechada antes desta
  // task, e toda venda de loja sem o toggle renderizado) é diferente de
  // `false` explícito: só `=== false` sai; ausente/`true`/qualquer outro
  // valor segue o fluxo normal de sempre.
  if (paymentDetailsAncora?.emitir_nota === false) {
    return NextResponse.json({ skipped: true, reason: 'Emissão desativada para esta venda' });
  }

  // Venda 100% cortesia (sem nenhum pagamento real) — achado ao vivo,
  // loja Sertão (2026-09-15): a SEFAZ rejeita (cStat=899 "Informado
  // incorretamente o campo meio de pagamento") uma NFC-e com tPag=90 ("Sem
  // pagamento") e vPag maior que zero — que é exatamente o que
  // `lib/fiscal/xml.ts` monta hoje pra uma venda inteira em cortesia (usa
  // o valor cheio do pedido, não zero). Decisão do dono: cortesia não teve
  // cobrança real de cliente nenhuma, então não faz sentido fiscal emitir
  // nota nenhuma pra ela — pula igual ao opt-out `emitir_nota === false`
  // acima, nunca grava linha em fiscal_notas (não é erro, é uma venda que
  // nunca devia ter tentado emitir).
  const metodosPagamento = Array.isArray((paymentDetailsAncora as any)?.methods)
    ? ((paymentDetailsAncora as any).methods as Array<{ method?: string; amount?: number }>)
    : null;
  if (metodosPagamento && metodosPagamento.every((m) => m.method === 'COURTESY')) {
    return NextResponse.json({ skipped: true, reason: 'Venda 100% cortesia — sem pagamento real, nota fiscal não é emitida' });
  }

  // 1.5. Guarda de idempotência — nada nesta rota impede que o mesmo
  // orderId/tableId seja chamado duas vezes (retry de rede do fire-and-
  // forget que vai chamar essa rota, ou dois garçons fechando a mesma mesa
  // quase ao mesmo tempo). Sem essa checagem, duas chamadas concorrentes
  // rodariam o pipeline duas vezes e gerariam DOIS documentos autorizados
  // pra mesma venda, cada um com número próprio — o mesmo tipo de problema
  // de compliance que o design de duas fases deste arquivo existe pra
  // evitar, só que chegando por outro ângulo (duplicação de tentativa, não
  // duplicação de reemissão). 'erro'/'rejeitada' ficam de fora de
  // propósito: uma tentativa que falhou antes de qualquer documento existir
  // não deve travar uma nova tentativa. Backstop de banco (índice único
  // parcial) em supabase/migrations/036_fiscal_notas_indice_idempotencia_fix.sql
  // cobre a janela de corrida entre esta checagem e o insert final, que
  // esta query sozinha não fecha.
  //
  // BUG CRÍTICO corrigido em 2026-08-05 (2ª rodada de revisão): a chave de
  // idempotência NÃO pode ser só (store_id, table_id) — `table_id`
  // identifica a MESA física, que é reutilizada o dia inteiro (mesa 5 do
  // almoço não é a mesma venda que a mesa 5 do jantar). A primeira versão
  // deste guard deixava `order_id` sempre `null` no caminho de mesa, então
  // TODA venda futura daquela mesa colidia com a primeira já autorizada —
  // silenciosamente parava de emitir nota pra aquela mesa pro resto da
  // existência dela. Corrigido usando `orderIds[0]` (a primeira `order` da
  // sessão de fechamento, ver `.order('created_at')` acima — precisa ser
  // determinístico) como âncora que identifica a VENDA, não a mesa: dois
  // fechamentos diferentes da mesma mesa sempre têm `orders` novas (UUIDs
  // novos), nunca colidem; o mesmo fechamento (retry) sempre resolve a
  // mesma âncora, e por isso ainda é detectado como duplicata.
  //
  // Só 'autorizada' bloqueia (Task 17, 2026-08-06 — antes também incluía
  // 'pendente'): um documento 'pendente' (ver checagem de destinatário
  // ausente logo abaixo) nunca tocou a SEFAZ, então não existe risco de
  // duplicar nada lá — bloquear nele só impediria pra sempre o fluxo que
  // esta task existe pra viabilizar (lojista preenche o CPF/CNPJ depois e
  // clica "Reemitir", que chama esta mesma rota de novo com o mesmo
  // orderId/tableId). Mesmo tratamento que 'erro'/'rejeitada' já recebiam.
  // Migration 037 aplica o mesmo ajuste no índice único do banco.
  const tableIdParaChecagem = body.tableId ?? null;
  const orderIdParaChecagem = orderIds[0];
  // Nota por pessoa (migration 055): a chave de idempotência precisa incluir
  // pessoaNome, senão a nota da 2ª pessoa da mesma mesa seria vista como
  // "duplicata" da 1ª e nunca emitiria. `pessoaNome` ausente/vazio continua
  // resolvendo pra `is('pessoa_identificador', null)`, idêntico ao
  // comportamento de sempre pro caminho automático (pedido inteiro).
  const pessoaNome = body.pessoaNome?.trim() || null;
  // Emissão AUTOMÁTICA de mesa (fechamento, sem itemIds e sem orderId): a busca de
  // pedidos pega o último 'delivered' da mesa numa janela de 5 min. Fechar uma mesa
  // vazia logo depois de uma venda fazia o pedido VELHO voltar a ser emitido quando a
  // nota anterior tinha sido cancelada (só 'autorizada' bloqueava). Aqui um pedido que
  // já teve nota cancelada também bloqueia o caminho automático; reemitir depois de
  // cancelar continua possível na mão (Notas fiscais → Reemitir, caminho por orderId).
  const emissaoAutomaticaDeMesa = !!body.tableId && !body.orderId && !body.itemIds?.length;
  // Trava do banco por VENDA (02/11/2026): pega aqui, com os pedidos já resolvidos e ANTES da guarda abaixo — senão
  // {tableId} (fechamento) e {orderId} (reenvio/reemissão) da mesma venda passavam juntos pela consulta.
  if (!(await adquirirTravaDaVenda(travaDoBanco, chaveDaVendaResolvida({ storeId, pedidos: pedidosDaVenda, pessoa: pessoaNome })))) {
    return NextResponse.json({ skipped: true, reason: 'Já existe uma emissão em andamento para esta venda' });
  }
  // 'contingencia' também bloqueia (02/11/2026): o cupom em contingência JÁ foi entregue ao cliente e a retransmissão
  // em background vai autorizá-lo — emitir de novo aqui seria a segunda nota da mesma venda.
  const statusQueBloqueiam = emissaoAutomaticaDeMesa ? ['autorizada', 'contingencia', 'cancelada'] : ['autorizada', 'contingencia'];
  let checagemIdempotencia = admin
    .from('fiscal_notas')
    .select('id')
    .eq('store_id', storeId)
    .eq('order_id', orderIdParaChecagem)
    .in('status', statusQueBloqueiam);
  // Nota da venda inteira (sem pessoa): a âncora (order_id) já identifica a venda, sem olhar table_id — igual ao índice
  // único fiscal_notas_unico_venda_v2 (192). Antes, uma reemissão por {orderId} (table_id null) não via a nota do
  // fechamento por {tableId} e emitia de novo. Nota por pessoa continua com table_id (índice fiscal_notas_unico_por_pessoa).
  if (pessoaNome) {
    checagemIdempotencia = (tableIdParaChecagem
      ? checagemIdempotencia.eq('table_id', tableIdParaChecagem)
      : checagemIdempotencia.is('table_id', null)).eq('pessoa_identificador', pessoaNome);
  } else {
    checagemIdempotencia = checagemIdempotencia.is('pessoa_identificador', null);
  }
  const { data: notasExistentes } = await checagemIdempotencia.limit(1);
  if (notasExistentes && notasExistentes.length > 0) {
    return NextResponse.json({ skipped: true, reason: 'Nota já existe para esta venda' });
  }

  // 2. Config da loja — decide SE emite e QUAL modelo.
  const config = await carregarConfigFiscalDaLoja(admin, storeId);
  if (!config || config.modelo_emissao_automatica === 'nenhuma') {
    return NextResponse.json({ skipped: true, reason: 'Loja sem emissão automática configurada' });
  }
  const modelo: '55' | '65' = config.modelo_emissao_automatica === 'nfe' ? '55' : '65';
  // Série do AMBIENTE atual (migration 086): produção tem série/contador próprios.
  const emProducao = config.ambiente === 'producao';
  const serie = modelo === '55'
    ? (emProducao ? config.nfe_serie_producao : config.nfe_serie)
    : (emProducao ? config.nfce_serie_producao : config.nfce_serie);
  if (!serie) {
    return NextResponse.json({ skipped: true, reason: `Série de ${emProducao ? 'PRODUÇÃO' : 'homologação'} do modelo ${modelo} não configurada` });
  }
  if (modelo === '65') {
    const { data: cscCheck } = await admin
      .from('store_fiscal_config_secrets')
      .select('csc_homologacao, cscid_homologacao, csc_producao, cscid_producao')
      .eq('store_id', storeId)
      .maybeSingle();
    const temCsc = emProducao ? (cscCheck?.csc_producao && cscCheck?.cscid_producao) : (cscCheck?.csc_homologacao && cscCheck?.cscid_homologacao);
    if (!temCsc) {
      // Antes de gastar número: sem CSC do ambiente a nota nunca sai.
      return NextResponse.json({ ok: false, reason: `CSC de ${emProducao ? 'PRODUÇÃO' : 'homologação'} não cadastrado` });
    }
  }

  // 3. Certificado + senha + cadeia (metadados agora; o download/extração do
  // .pfx continua acontecendo mais abaixo, junto da validação de CNPJ — ver
  // lib/fiscal/carregarCredenciaisFiscaisDaLoja.ts pro porquê de as peças
  // serem granulares em vez de uma chamada só aqui).
  const certMeta = await carregarMetadadosCertificadoDaLoja(admin, storeId);
  if (!certMeta) {
    return NextResponse.json({ skipped: true, reason: 'Loja sem certificado digital configurado' });
  }

  // 4. Itens da venda (com NCM do produto).
  // Nota por pessoa (migration 055): `itemIds`, quando presente, restringe
  // aos itens dessa pessoa; sempre exclui itens já cobertos por outra nota
  // AUTORIZADA (`fiscal_nota_id`) — sem isso, o fechamento final da mesa
  // (caminho automático, sem itemIds) cobraria de novo o que já foi
  // faturado individualmente no meio do serviço.
  let queryItems = admin
    .from('order_items')
    .select('id, quantity, status, price_at_time, selected_options, fiscal_nota_id, product:products(id, name, ncm, omie_codigo)')
    .in('order_id', orderIds)
    .is('fiscal_nota_id', null);
  if (body.itemIds?.length) {
    queryItems = queryItems.in('id', body.itemIds);
  }
  const { data: items } = await queryItems;

  const itensValidos = (items ?? []).filter((i) => i.status !== 'canceled');
  if (!itensValidos.length) {
    // Caminho automático (sem itemIds) com tudo já faturado individualmente
    // não é erro nem precisa gravar linha nenhuma — é exatamente o efeito
    // esperado quando toda a mesa já saiu com nota por pessoa.
    return NextResponse.json({ skipped: true, reason: 'Nenhum item pendente de faturamento' });
  }

  const itemSemNcm = itensValidos.find((i) => !normalizarNcm((i as any).product?.ncm));
  const valorTotal = itensValidos.reduce((soma, i) => soma + i.quantity * Number(i.price_at_time), 0);

  // Desconto liberado pelo gerente (desconto-gerente, 15/12/2026): payment_details.discount da âncora. A nota leva o desconto da
  // conta (ou a parte proporcional, se cobre só parte dos itens da venda) como vDesc, e o vNF fica igual ao valor cobrado. Venda
  // sem desconto (todas as de hoje) não passa por aqui: `descontoNota` = 0 e nenhuma consulta a mais.
  let descontoNota = 0;
  if (descontoDoPedido(paymentDetailsAncora)) {
    const { data: itensDeTodaVenda } = await admin
      .from('order_items')
      .select('quantity, price_at_time, status')
      .in('order_id', orderIds);
    const valorItensDaVenda = (itensDeTodaVenda ?? [])
      .filter((i: { status: string | null }) => i.status !== 'canceled')
      .reduce((soma: number, i: { quantity: number; price_at_time: number | string }) => soma + i.quantity * Number(i.price_at_time), 0);
    descontoNota = descontoDaNota({ paymentDetails: paymentDetailsAncora, valorItensDaNota: valorTotal, valorItensDaVenda });
  }

  const notaBase = {
    store_id: storeId,
    table_id: body.tableId ?? null,
    // Sempre populado, mesmo no caminho de mesa (bug corrigido acima, ver
    // comentário na guarda de idempotência) — `orderIds[0]` é a primeira
    // `order` da sessão de fechamento, âncora estável que identifica esta
    // VENDA especificamente, não só a mesa física.
    order_id: orderIds[0],
    modelo,
    ambiente: config.ambiente as 'homologacao' | 'producao',
    valor_total: valorTotal,
    pessoa_identificador: pessoaNome,
  };

  // Cópia local (NTB_FISCAL_BLOQUEADO=1): a nota nasce como NÃO emitida, com o motivo, ANTES de baixar certificado ou gastar
  // numeração. Em produção (sem a variável) este bloco não faz nada. A trava de verdade continua em lib/fiscal/soap.ts.
  const bloqueioFiscal = mensagemBloqueioFiscal(process.env, 'a emissão da nota');
  if (bloqueioFiscal) {
    const { error: insertErr } = await admin.from('fiscal_notas').insert({ ...notaBase, status: 'erro', motivo_erro: bloqueioFiscal });
    if (insertErr) console.error('Emissão fiscal: falha ao gravar fiscal_notas (emissão bloqueada neste ambiente):', insertErr);
    return NextResponse.json({ ok: false, reason: bloqueioFiscal });
  }

  if (itemSemNcm) {
    const { error: insertErr } = await admin.from('fiscal_notas').insert({
      ...notaBase,
      status: 'erro',
      motivo_erro: `Produto "${(itemSemNcm as any).product?.name}" sem NCM cadastrado.`,
    });
    if (insertErr) console.error('Emissão fiscal: falha ao gravar fiscal_notas (item sem NCM):', insertErr);
    return NextResponse.json({ ok: false, reason: 'Item sem NCM' });
  }

  // Falta/documento inválido de destinatário pra NF-e (Task 17) — checado
  // ANTES de qualquer coisa da FASE 1, especificamente antes da numeração
  // (passo 5 logo abaixo): nenhum número fiscal pode ser consumido por uma
  // tentativa que já nasce incompleta ou fadada à rejeição. Diferente do
  // erro genérico que `montarXmlNota` lançaria (o que cairia no catch da
  // FASE 1 como 'erro' DEPOIS de já ter gasto um número), aqui a nota grava
  // direto como 'pendente' com um motivo claro — o lojista preenche/corrige
  // o documento depois pela aba "Notas Fiscais" e clica "Reemitir" (Task
  // 16), que chama esta mesma rota de novo com o mesmo orderId/tableId.
  // `.trim()` cobre o caso de a UI mandar `destinatario: { cpfCnpj: '',
  // nome: '' }` (campo deixado em branco, não omitido) como equivalente a
  // "sem destinatário".
  // 2026-09-21: NFC-e (65) passou a aceitar o mesmo documento também, mas
  // OPCIONAL (pedido do dono, confirmado com o Ramon — o cupom do Sertão já
  // deixa o cliente associar CPF/CNPJ no final). Só a exigência de
  // "obrigatório" continua exclusiva do modelo 55; a validação de tamanho
  // (mesma regra, mesma decisão de não validar dígito verificador — ver
  // comentário original abaixo) vale pros dois modelos quando o campo vem
  // preenchido, pra nunca queimar um número fiscal com um valor claramente
  // errado.
  const cpfCnpjDigits = (body.destinatario?.cpfCnpj ?? '').replace(/\D/g, '');
  if (modelo === '55' && !cpfCnpjDigits) {
    const { error: insertErr } = await admin.from('fiscal_notas').insert({
      ...notaBase,
      status: 'pendente',
      motivo_erro: 'Falta documento do destinatário para NF-e.',
    });
    if (insertErr) console.error('Emissão fiscal: falha ao gravar fiscal_notas (pendente por falta de destinatário):', insertErr);
    return NextResponse.json({ ok: false, reason: 'Falta documento do destinatário para NF-e.' });
  }
  // Validação de tamanho (achado de revisão, Task 17 2ª rodada): sem isso,
  // um CPF/CNPJ digitado errado (ex.: "123") passava batido até virar
  // `<CPF>123</CPF>` no XML — consumindo um número fiscal de verdade só
  // pra voltar rejeição garantida da SEFAZ. CPF tem 11 dígitos, CNPJ tem
  // 14; qualquer outro tamanho não é nem um nem outro. Não valida dígito
  // verificador (nenhum outro ponto do pipeline fiscal faz isso hoje, ver
  // brief da task — um valor "fake-shaped" tipo '11111111111' é válido
  // aqui de propósito, só o tamanho é checado). Pra NFC-e, vazio é válido
  // (documento é opcional) — só entra aqui quando algo foi digitado.
  if (cpfCnpjDigits && cpfCnpjDigits.length !== 11 && cpfCnpjDigits.length !== 14) {
    const { error: insertErr } = await admin.from('fiscal_notas').insert({
      ...notaBase,
      status: 'pendente',
      motivo_erro: 'CPF/CNPJ do destinatário inválido.',
    });
    if (insertErr) console.error('Emissão fiscal: falha ao gravar fiscal_notas (pendente por CPF/CNPJ inválido):', insertErr);
    return NextResponse.json({ ok: false, reason: 'CPF/CNPJ do destinatário inválido.' });
  }

  // Emitente + certificado (achado crítico da revisão final de branch,
  // 2026-08-06): o CNPJ do emitente NUNCA pode vir de
  // `config.cnpj_autorizado` (store_fiscal_config) — esse campo é do grupo
  // OPCIONAL `<autXML>` (CNPJ do escritório de contabilidade autorizado a
  // baixar o XML, ver uso mais abaixo), não o CNPJ de quem emite. Usar
  // aquele campo como CNPJ do emitente tinha dois desfechos ruins: campo
  // vazio (o caso comum, é opcional) → CNPJ zerado/vazio → rejeição
  // garantida da SEFAZ; ou, se a loja preenchesse o campo com o CNPJ real
  // do contador (o uso pretendido dele) → uma NF-e/NFC-e REAL emitida em
  // nome da empresa ERRADA. `stores.cnpj` é a fonte de verdade de sempre
  // (migration 025 deliberadamente não criou coluna própria pra isso,
  // porque essa já bastava — ver AGENTS.md). Confere também contra o CNPJ
  // extraído do próprio certificado digital (`extrairCertificado` já
  // devolvia esse dado, mas nunca era usado) — um certificado que não
  // pertence à loja emitiria um documento fiscal REAL em nome de outra
  // empresa, o tipo de erro que precisa travar ANTES de qualquer
  // transmissão, não só logar depois. Feito ANTES da numeração (nenhum
  // número fiscal consumido por uma tentativa que já nasce inválida) — o
  // certificado baixado/extraído aqui é reaproveitado dentro da FASE 1 via
  // `certificadoValidado`, pra não baixar/extrair duas vezes.
  // `name` vem junto só pro cabeçalho do cupom de contingência (o cupom
  // normal é gerado pela lib de DANFE a partir do próprio XML, e por isso
  // nunca precisou do nome da loja aqui) — mesma query, sem round-trip extra.
  const { data: storeRow } = await admin.from('stores').select('cnpj, name').eq('id', storeId).maybeSingle();
  const cnpjLoja = (storeRow?.cnpj || '').replace(/\D/g, '');
  const nomeLoja = storeRow?.name || '';

  let certificadoValidado: { certPem: string; keyPem: string; certComCadeia: string };
  try {
    const { certPem, keyPem, certComCadeia, cnpjCertificado } = await extrairCertificadoDaLoja(admin, certMeta);

    if (!cnpjLoja) {
      const { error: insertErr } = await admin.from('fiscal_notas').insert({
        ...notaBase,
        status: 'erro',
        motivo_erro: 'Loja sem CNPJ cadastrado — não é possível identificar o emitente.',
      });
      if (insertErr) console.error('Emissão fiscal: falha ao gravar fiscal_notas (loja sem CNPJ):', insertErr);
      return NextResponse.json({ ok: false, reason: 'Loja sem CNPJ cadastrado.' });
    }

    // `cnpjCertificado` pode vir `null` se a extração não conseguir achar
    // um padrão de 14 dígitos no CN do certificado (formato inesperado) —
    // nesse caso não há base pra afirmar incompatibilidade, então não
    // bloqueia (evita falso positivo travando emissão de um certificado
    // legítimo só porque o CN não bateu no regex). Só bloqueia numa
    // incompatibilidade AFIRMATIVA (os dois valores existem e divergem).
    if (cnpjCertificado && cnpjCertificado !== cnpjLoja) {
      const { error: insertErr } = await admin.from('fiscal_notas').insert({
        ...notaBase,
        status: 'erro',
        motivo_erro: 'Certificado não corresponde ao CNPJ da loja.',
      });
      if (insertErr) console.error('Emissão fiscal: falha ao gravar fiscal_notas (certificado não corresponde à loja):', insertErr);
      return NextResponse.json({ ok: false, reason: 'Certificado não corresponde ao CNPJ da loja.' });
    }

    certificadoValidado = { certPem, keyPem, certComCadeia };
  } catch (e) {
    const { error: insertErr } = await admin.from('fiscal_notas').insert({
      ...notaBase,
      status: 'erro',
      motivo_erro: e instanceof Error ? e.message : 'Falha ao validar certificado digital.',
    });
    if (insertErr) console.error('Emissão fiscal: falha ao gravar fiscal_notas (pré-validação de certificado):', insertErr);
    return NextResponse.json({ ok: false, reason: e instanceof Error ? e.message : 'Falha ao validar certificado digital.' });
  }

  // ════════════════════════════════════════════════════════════════════════
  // FASE 1 — numeração, montagem/assinatura do XML e transmissão à SEFAZ.
  // Nenhum documento fiscal existe até esta fase terminar com cStat=100.
  // Qualquer falha aqui (exceção OU rejeição da SEFAZ) é segura de marcar
  // como 'erro'/'rejeitada': uma reemissão futura pega numeração nova, sem
  // nenhum documento órfão do lado da SEFAZ.
  // ════════════════════════════════════════════════════════════════════════
  let chave!: string;
  let numero!: number;
  let xmlAssinado!: string;
  let resposta!: Awaited<ReturnType<typeof transmitirNota>>;
  // Chave que de fato foi para a SEFAZ (só existe depois do passo 10 começar). Com ela, numa falha de transporte, a
  // gente PERGUNTA à SEFAZ se a nota foi autorizada antes de emitir em contingência com o mesmo número.
  let chaveTransmitida: string | null = null;
  // Achado real (2026-08-27, venda ao vivo): valorTotal (calculado acima,
  // antes do XML existir) é só o subtotal dos itens — nunca incluiu a taxa
  // de serviço, divergindo do histórico de vendas e do comprovante impresso
  // (que sempre mostraram o total certo). Assim que montarXmlNota calcula o
  // vNF real (subtotal + vOutro), este vira A fonte de verdade pro
  // valor_total gravado em fiscal_notas dali em diante — nunca dois números
  // divergentes pro mesmo documento. Inicializado com valorTotal (sem taxa)
  // como fallback só pro caso raríssimo de falhar ANTES da montagem do XML
  // (nem chega a ter um vNF calculado).
  let valorTotalComTaxa: number = valorTotal;
  // Hoisted pra ficar acessível no bloco de envio pra Omie (after(), pós
  // cStat=100, ver mais abaixo) — mesmos itens já usados pra montar o XML
  // desta nota, nunca recalculados.
  let itensXml: ItemNota[] = [];
  // Contingência (2026-09-15): os parâmetros EXATOS já usados pra montar o
  // XML online, guardados pra poder remontar o mesmo documento com
  // `tpEmis: 9` numa falha de transporte — nunca remontados a partir dos
  // itens crus, senão o XML de contingência poderia divergir do que foi
  // tentado online (pagamentos, destinatário, vNF com taxa de serviço).
  // `null` enquanto a montagem não aconteceu: uma falha ANTES disso
  // (numeração, certificado) nunca pode virar contingência.
  let paramsXmlUsados: MontarXmlParams | null = null;

  try {
    // 5. Numeração atômica.
    const { data: numeroGerado, error: numeroErr } = await admin.rpc('increment_fiscal_numero_secure', {
      p_store_id: storeId,
      p_modelo: modelo,
    });
    if (numeroErr) throw new Error(`Falha ao gerar numeração fiscal: ${numeroErr.message}`);
    numero = numeroGerado as number;

    // 6. Monta itens do XML.
    // Mesma montagem da nota em contingência do computador da loja (lib/fiscal/paramsDaVenda.ts).
    itensXml = itensDaVenda(itensValidos as unknown as ItemVenda[]);

    // 7. Certificado — já baixado/extraído/validado contra stores.cnpj
    // ANTES da numeração (ver bloco `certificadoValidado` acima), reaproveitado
    // aqui em vez de baixar/extrair de novo.
    const { certPem, keyPem, certComCadeia } = certificadoValidado;

    // Taxa de serviço como item próprio do cupom (pedido do Ramon, 03/10/2026): usa o produto de
    // taxa percentual da loja (ex.: 90875 "Taxa de Serviço (10%)"). Sem ele, segue o rateio antigo.
    const { data: produtoTaxa } = await admin
      .from('products')
      .select('name, omie_codigo, ncm')
      .eq('store_id', storeId)
      .eq('fee_type', 'percent')
      .not('omie_codigo', 'is', null)
      .limit(1)
      .maybeSingle();

    // 8. Monta e assina o XML.
    const paramsXml: MontarXmlParams = montarParamsDaVenda({
      config,
      cnpjLoja,
      modelo,
      serie,
      numero,
      itensXml,
      produtoTaxa: produtoTaxa as ProdutoTaxaVenda | null,
      destinatario: body.destinatario,
      // Forma de pagamento real da venda (payment_details.methods da âncora).
      pagamentos: Array.isArray((paymentDetailsAncora as any)?.methods)
        ? ((paymentDetailsAncora as any).methods as PagamentoNota[])
        : undefined,
      desconto: descontoNota,
    });
    paramsXmlUsados = paramsXml;
    const montado = montarXmlNota(paramsXml);
    chave = montado.chave;
    valorTotalComTaxa = montado.valorTotalComTaxa;

    xmlAssinado = assinarXmlNota(montado.xml, montado.infNFeId, certPem, keyPem);

    // 9. QR Code (só NFC-e).
    if (modelo === '65') {
      const { data: fiscalSecret } = await admin
        .from('store_fiscal_config_secrets')
        .select('csc_homologacao, cscid_homologacao, csc_producao, cscid_producao')
        .eq('store_id', storeId)
        .maybeSingle();
      const csc = config.ambiente === 'homologacao' ? fiscalSecret?.csc_homologacao : fiscalSecret?.csc_producao;
      const idCsc =
        config.ambiente === 'homologacao' ? fiscalSecret?.cscid_homologacao : fiscalSecret?.cscid_producao;
      if (!csc || !idCsc) throw new Error('CSC/CSCID não configurado pro ambiente atual da loja.');

      // URLs corretas do ambiente (homologação/produção) — antes ficavam
      // hardcoded sempre em homologação (achado de revisão, 2026-08-05):
      // uma nota autorizada em produção teria QR Code funcional (o hash não
      // depende dessas URLs, só do CSC) mas o cupom impresso apontaria pro
      // host de teste. Ver lib/fiscal/soap.ts (resolverEndpointsNfceConsulta).
      const { urlQrCode, urlChave } = resolverEndpointsNfceConsulta(config.ambiente);

      const { supl } = montarQrCode({
        chave,
        tpAmb: config.ambiente === 'homologacao' ? 2 : 1,
        idCsc,
        csc,
        urlQrCode,
        urlChave,
      });
      xmlAssinado = inserirSuplNoXmlAssinado(xmlAssinado, supl);
    }

    // 10. Transmite.
    chaveTransmitida = chave;
    resposta = await transmitirNota({
      modelo,
      ambiente: config.ambiente,
      xmlAssinadoComSupl: xmlAssinado,
      certPem: certComCadeia,
      keyPem,
    });
  } catch (e) {
    const mensagemErro = e instanceof Error ? e.message : 'Erro desconhecido na emissão.';

    // Falha de TRANSPORTE (rede/DNS/TLS/timeout — a exceção vem de dentro de
    // transmitirNota, ver lib/fiscal/soap.ts: `req.on('error', reject)` e o
    // timeout de 30s) — é exatamente o cenário que a contingência offline
    // existe pra cobrir: a SEFAZ está inalcançável, mas a venda já
    // aconteceu de verdade e o cliente precisa de um cupom agora.
    //
    // Qualquer OUTRA exceção desta fase (numeração, CSC ausente, XML que
    // não monta, assinatura que falha) continua caindo em 'erro' — nunca
    // vira contingência às cegas. A guarda `paramsXmlUsados` reforça isso
    // estruturalmente: só existe XML de contingência possível se o XML
    // online já tinha sido montado com sucesso, o que só acontece nos
    // passos 8/9/10 (assinatura, QR, transmissão).
    const codigoErro = (e as { code?: string } | null)?.code;
    const ehFalhaDeTransporte =
      mensagemErro.includes('Timeout na transmissão pra SEFAZ') ||
      codigoErro === 'ECONNREFUSED' ||
      codigoErro === 'ENOTFOUND' ||
      codigoErro === 'ETIMEDOUT' ||
      codigoErro === 'ECONNRESET' ||
      codigoErro === 'EAI_AGAIN' ||
      codigoErro === 'EHOSTUNREACH' ||
      codigoErro === 'ENETUNREACH' ||
      codigoErro === 'EPIPE';

    // `modelo === '65'`: contingência offline (tpEmis=9) é um mecanismo
    // ESPECÍFICO de NFC-e. NF-e (modelo 55) tem mecanismos próprios de
    // contingência (FS-DA em formulário de segurança, EPEC) que este
    // codebase não implementa — mandar uma NF-e por este caminho geraria um
    // documento inválido. Modelo 55 nesta mesma condição mantém o
    // comportamento anterior à feature de contingência: 'erro'.
    const autorizadaMesmo =
      ehFalhaDeTransporte && paramsXmlUsados && modelo === '65' && chaveTransmitida
        ? await consultarSeAutorizou(chaveTransmitida, modelo, config.ambiente, certificadoValidado)
        : null;
    if (autorizadaMesmo) {
      console.error(`Emissão fiscal: ${mensagemErro} — mas a SEFAZ AUTORIZOU a chave ${chaveTransmitida}; segue como autorizada.`);
      resposta = autorizadaMesmo;
    } else if (ehFalhaDeTransporte && paramsXmlUsados && modelo === '65') {
      console.error('Emissão fiscal: falha de transporte pra SEFAZ, caindo pra contingência:', e);
      return await emitirEmContingencia({
        admin,
        storeId,
        nomeLoja,
        serie,
        paramsXml: paramsXmlUsados,
        itensXml,
        itensValidos,
        notaBase,
        certificado: certificadoValidado,
        motivoOriginal: mensagemErro,
        xmlOnline: chaveTransmitida ? xmlAssinado : null,
      });
    } else {
      const { error: insertErr } = await admin.from('fiscal_notas').insert({
        ...notaBase,
        valor_total: valorTotalComTaxa,
        status: 'erro',
        motivo_erro: mensagemErro,
      });
      if (insertErr) console.error('Emissão fiscal: falha ao gravar fiscal_notas (erro pré-autorização):', insertErr);
      console.error('Emissão fiscal falhou (fase pré-autorização):', e);
      return NextResponse.json({ ok: false, reason: e instanceof Error ? e.message : 'Erro desconhecido' });
    }
  }

  // A resposta CHEGOU (sem exceção), mas a SEFAZ não analisou o documento:
  // ou não veio cStat reconhecível (página de erro HTML de gateway, corpo
  // vazio, conexão cortada no meio do body — falha de transporte disfarçada
  // de resposta HTTP), ou veio um cStat de INDISPONIBILIDADE do serviço
  // (105/106/108/109 — ver `ehSefazIndisponivel` em lib/fiscal/soap.ts).
  // Nos dois casos a contingência é o desfecho certo: é literalmente a
  // condição que esta feature existe pra sobreviver. Antes desta correção,
  // só o caso `null` caía aqui — uma SEFAZ alcançável mas PARALISADA
  // (cStat=108/109) escorregava pro branch `cStat !== '100'` logo abaixo e
  // virava 'rejeitada' pra sempre, deixando uma venda real sem nenhum
  // caminho válido pra virar documento fiscal.
  //
  // Rejeição de negócio de verdade (cStat presente, != '100' e fora dessa
  // lista — ex.: 204 Duplicidade, 899 pagamento incorreto) continua intocada.
  // `modelo === '65'` pelo mesmo motivo do site de exceção acima: tpEmis=9 é
  // mecanismo de NFC-e, NF-e mantém o comportamento pré-feature.
  // Mesma pergunta à SEFAZ antes da contingência: lote em processamento (105) ou corpo cortado pode ter autorizado.
  if (ehSefazIndisponivel(resposta.cStat) && paramsXmlUsados && modelo === '65') {
    const autorizada = await consultarSeAutorizou(chave, modelo, config.ambiente, certificadoValidado);
    if (autorizada) resposta = autorizada;
  }
  if (ehSefazIndisponivel(resposta.cStat) && paramsXmlUsados && modelo === '65') {
    const motivoIndisponivel = resposta.cStat
      ? `SEFAZ indisponível na transmissão (cStat=${resposta.cStat} ${resposta.xMotivo ?? ''}).`.replace(/\s+\)/, ')')
      : `Falha de transporte na transmissão pra SEFAZ (HTTP ${resposta.httpStatus}).`;
    console.error(`Emissão fiscal: ${motivoIndisponivel} Caindo pra contingência.`);
    return await emitirEmContingencia({
      admin,
      storeId,
      nomeLoja,
      serie,
      paramsXml: paramsXmlUsados,
      itensXml,
      itensValidos,
      notaBase,
      certificado: certificadoValidado,
      motivoOriginal: motivoIndisponivel,
      xmlOnline: xmlAssinado,
    });
  }

  if (resposta.cStat !== '100') {
    // cStat null = a resposta não trouxe um código de negócio reconhecível
    // (ex.: página de erro HTML, corpo vazio, transporte quebrado no meio) —
    // não é uma rejeição de negócio de verdade, então não afirmamos
    // 'rejeitada' (que implicaria "a SEFAZ analisou e recusou"); tratamos
    // como 'erro' igual a uma falha pré-transmissão. Com cStat presente e
    // diferente de '100', é uma rejeição de negócio real da SEFAZ.
    const status: 'rejeitada' | 'erro' = resposta.cStat ? 'rejeitada' : 'erro';
    const motivo = resposta.cStat
      ? `cStat=${resposta.cStat} ${resposta.xMotivo ?? ''}`.trim()
      : `Falha de transporte na transmissão pra SEFAZ (HTTP ${resposta.httpStatus}).`;

    const { error: insertErr } = await admin.from('fiscal_notas').insert({
      ...notaBase,
      valor_total: valorTotalComTaxa,
      status,
      chave_acesso: chave,
      numero,
      serie,
      motivo_erro: motivo,
    });
    if (insertErr) console.error('Emissão fiscal: falha ao gravar fiscal_notas (rejeição/erro de transmissão):', insertErr);
    // Número já usado na SEFAZ (outro sistema emitiu nessa série antes):
    // 539 = duplicidade com diferença na chave, 204 = duplicidade. Nada foi
    // autorizado com ESTE número por nós, então tenta de novo com o próximo
    // (o contador já avançou). Limite de tentativas pra nunca entrar em loop.
    const tentativa = Number(request.headers.get('x-ntb-tentativa-numero') || '0');
    if ((resposta.cStat === '539' || resposta.cStat === '204') && tentativa < 50) {
      return fetch(new URL('/api/fiscal/emitir', request.nextUrl.origin), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-ntb-tentativa-numero': String(tentativa + 1) },
        body: JSON.stringify(body),
      }).then(async (r) => NextResponse.json(await r.json().catch(() => ({ ok: false })), { status: r.status }));
    }
    return NextResponse.json({ ok: false, cStat: resposta.cStat, xMotivo: resposta.xMotivo });
  }

  // ════════════════════════════════════════════════════════════════════════
  // A partir daqui, cStat === '100': a nota está AUTORIZADA de verdade na
  // SEFAZ, com chave/protocolo definitivos. Nada a partir deste ponto pode
  // fazer a linha gravar como 'erro'/'rejeitada' — ver comentário no topo
  // do arquivo pro porquê (duplicação de documento fiscal numa reemissão
  // futura seria um problema real de compliance).
  // ════════════════════════════════════════════════════════════════════════

  // FASE 2 — monta nfeProc, gera o PDF (DANFE/DANFCe), sobe os dois pro
  // Storage, grava fiscal_notas e marca order_items.fiscal_nota_id.
  // Qualquer falha aqui vira só um motivo_erro informativo, nunca muda o
  // status de 'autorizada'. Extraída pra lib/fiscal/salvarNotaAutorizada.ts
  // pra ser compartilhada com a retransmissão em background de notas que
  // nasceram em contingência.
  const { motivoPosAutorizacao, notaId: notaIdSalva } = await salvarNotaAutorizada({
    storeId,
    modelo,
    chave,
    numero,
    serie,
    xmlAssinado,
    protocoloXmlBruto: resposta.xmlBruto,
    protocolo: resposta.protocolo,
    valorTotalComTaxa,
    notaBase,
    itensValidos,
  });

  // Envio pra Omie (2026-09-05) — só NFC-e (modelo 65) por enquanto,
  // ver Global Constraints do plano/spec pro porquê do modelo 55 ficar
  // de fora. Fire-and-forget: falha aqui nunca muda o status da nota
  // já autorizada (mesmo princípio do resto desta rota a partir do
  // cStat=100). Mas o RESULTADO é gravado na própria nota (omie_status/
  // omie_erro, migration 157) e aparece em Notas fiscais: antes o fetch
  // não olhava a resposta (a rota do Estoque responde 200 até quando
  // falha) e o erro só ia pro log.
  if (modelo === '65') {
    after(async () => {
      try {
        // itensXml (ItemNota[]) e paymentDetailsAncora já foram montados
        // mais acima nesta mesma rota, pra construir o XML da própria nota
        // (ver "6. Monta itens do XML" e a chamada a montarXmlNota) —
        // reaproveitados aqui tal qual, nunca recalculados.
        const nfeProcXml = montarNfeProc(xmlAssinado, resposta.xmlBruto.match(/<protNFe[\s\S]*?<\/protNFe>/)?.[0] ?? '');
        const payload = montarPayloadIncluirNfce({
          chave,
          numero,
          serie,
          dataEmissao: new Date(),
          ambiente: config.ambiente,
          itens: itensXml,
          pagamentos: Array.isArray((paymentDetailsAncora as any)?.methods)
            ? ((paymentDetailsAncora as any).methods as PagamentoNota[])
            : [{ method: 'CASH', amount: valorTotalComTaxa }],
          nfeProcXml,
          nfceMd5: createHash('md5').update(nfeProcXml).digest('hex'),
          // Sempre não-nulo aqui: só chegamos neste bloco depois de
          // cStat==='100' (nota AUTORIZADA), que sempre traz protocolo —
          // o tipo em soap.ts é string|null por cobrir também as
          // respostas de rejeição/erro, que nunca chegam até aqui.
          protocolo: resposta.protocolo ?? '',
          valorTotal: valorTotalComTaxa,
          desconto: descontoNota,
        });

        await enviarNfceAutorizadaAoOmie(admin, storeId, notaIdSalva, payload);
      } catch (e) {
        // Só chega aqui se montar o payload falhar: o envio em si grava o próprio resultado.
        console.error('Envio de NFC-e pra Omie falhou (nota já autorizada, sem impacto no status):', e);
        await registrarEnvioOmie(admin, notaIdSalva, interpretarErroEnvioNfce(e)).catch(() => {});
      }
    });
  }

  return NextResponse.json({
    ok: true,
    chave,
    protocolo: resposta.protocolo,
    ...(motivoPosAutorizacao ? { pdfWarning: motivoPosAutorizacao } : {}),
  });
}


// Pergunta à SEFAZ se uma chave que acabou de falhar no transporte foi autorizada mesmo assim. Devolve uma resposta
// no formato de transmitirNota (cStat 100 + <protNFe>) para seguir pelo caminho normal de nota autorizada, ou null
// (não consta, outra situação ou a consulta também falhou: aí a contingência continua sendo o certo).
async function consultarSeAutorizou(
  chave: string,
  modelo: '55' | '65',
  ambiente: 'homologacao' | 'producao',
  certificado: { certComCadeia: string; keyPem: string },
): Promise<Awaited<ReturnType<typeof transmitirNota>> | null> {
  try {
    const r = await consultarSituacaoChave({ modelo, ambiente, chave, certPem: certificado.certComCadeia, keyPem: certificado.keyPem });
    if (r.situacao !== 'autorizada') return null;
    return { httpStatus: 200, cStat: '100', xMotivo: r.xMotivo, cStatLote: null, protocolo: r.protocolo, xmlBruto: r.xmlBruto };
  } catch (e) {
    console.error(`Emissão fiscal: consulta da chave ${chave} falhou, segue para contingência:`, e);
    return null;
  }
}
