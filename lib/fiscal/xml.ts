import { montarChaveAcesso } from './chaveAcesso';

export interface ItemNota {
  cProd: string; // código do produto (pode ser o id truncado ou omie_codigo)
  xProd: string; // descrição
  ncm: string;
  qCom: number;
  vUnCom: number;
  cfop?: string; // default 5102
}

export interface DestinatarioNota {
  cpfCnpj: string;
  nome: string;
}

export interface DadosEmitenteNota {
  cnpj: string;
  ie: string;
  razaoSocial: string;
  logradouro: string;
  numero: string;
  bairro: string;
  municipio: string;
  cMun: string; // código IBGE
  uf: string;
  cep: string;
  cUF: number; // código IBGE da UF (29 = BA)
  cstCsosnPadrao: string;
  cstPisPadrao: string;
  cstCofinsPadrao: string;
  autXmlCnpj?: string; // exigência específica da BA — CNPJ do escritório de contabilidade
  telefone?: string; // opcional — schema NFe aceita <fone> ausente
}

// Forma de pagamento real da venda (payment_details.methods, já existente
// desde a Task 2 do plano Frente de Caixa — ver AGENTS.md/StoreModule.tsx).
// Achado real (WhatsApp do Ramon, 2026-08-24): o `<pag>` do XML nunca lia
// isso — vinha hardcoded "01" (Dinheiro) sempre, mesmo quando a venda foi em
// crédito/débito/PIX. `amount` é o valor bruto realmente cobrado por esse
// método (pode incluir taxa de serviço embutida) — ver `pagamentos` abaixo
// pra como isso é conciliado com `vNF`.
export interface PagamentoNota {
  method: string; // 'CASH' | 'CREDIT' | 'DEBIT' | 'PIX' | 'COURTESY' | 'VOUCHER' — ver lib/labels.ts
  amount: number;
  brand?: string; // 'visa'|'mastercard'|'elo'|'amex'|'hipercard'|'outro' — ver CARD_BRAND_LABELS em lib/labels.ts
  /** Maquininha do cartão ('getnet'|'rede'|…, ver MAQUININHA_LABELS em lib/labels.ts). Não vai no XML; só no envio ao Omie. */
  acquirer?: string;
}

/**
 * Lista de pagamentos exatamente como sairão nos `<detPag>` do XML (mesma ordem, mesmos valores): sem cortesia nem valor 0, e o
 * último absorve o resto de arredondamento. Fonte única do XML e do envio ao Omie (a posição do pagamento é a chave do título
 * `nfce<nNF>-<n>` do Omie). `vOutro` é a taxa embutida (pago - produtos). Venda 100% cortesia devolve uma só linha COURTESY.
 * `descontoNota` (15/12/2026, desconto-gerente): desconto já rateado nos itens (vDesc). A base da nota passa a ser produtos menos
 * desconto, então o que sobra do pago em cima dela continua sendo a taxa e os detPag somam o vNF. Sem desconto (0) nada muda.
 */
export function pagamentosDoXml(pagamentos: PagamentoNota[], vProdTotal: number, descontoNota = 0): { lista: PagamentoNota[]; vOutro: number } {
  const base = descontoNota > 0 ? Number((vProdTotal - descontoNota).toFixed(2)) : vProdTotal;
  const pagosReais = pagamentos.filter((p) => p.method !== 'COURTESY' && p.amount > 0);
  if (pagosReais.length === 0) return { lista: [{ method: 'COURTESY', amount: Number(base.toFixed(2)) }], vOutro: 0 };
  const totalReal = pagosReais.reduce((sum, p) => sum + p.amount, 0);
  const vOutro = Math.max(0, Number((totalReal - base).toFixed(2)));
  let acumulado = 0;
  const lista = pagosReais.map((p, idx) => {
    const amount = idx === pagosReais.length - 1
      ? Number((base + vOutro - acumulado).toFixed(2))
      : Number(p.amount.toFixed(2));
    acumulado += amount;
    return { ...p, amount };
  });
  return { lista, vOutro };
}

/**
 * Desconto da conta rateado nos itens, em centavos inteiros (15/12/2026, desconto-gerente). Cada item recebe a parte proporcional
 * ao seu vProd (arredondada para baixo); o resto dos centavos vai para o ÚLTIMO item com valor, e só passa dele (para o anterior)
 * se o item não comportar. Nenhum item fica com vDesc maior que o próprio vProd. O desconto da nota nunca passa da soma dos
 * produtos: o que sobrar do desconto da conta (acima dos produtos) já saiu da taxa de serviço, que está fora dos itens.
 * Sem desconto (ou inválido): tudo zero, e o XML sai igual ao de antes.
 */
export function ratearDescontoNosItens(itens: Pick<ItemNota, 'qCom' | 'vUnCom'>[], desconto: number | undefined | null): { total: number; porItem: number[] } {
  const vProdCent = itens.map((i) => Math.round(Number((i.qCom * i.vUnCom).toFixed(2)) * 100));
  const somaCent = vProdCent.reduce((a, b) => a + b, 0);
  const pedido = Number.isFinite(desconto) && (desconto as number) > 0 ? Math.round((desconto as number) * 100) : 0;
  const totalCent = Math.min(pedido, somaCent);
  if (totalCent <= 0) return { total: 0, porItem: itens.map(() => 0) };
  const parte = vProdCent.map((v) => Math.floor((totalCent * v) / somaCent));
  let resto = totalCent - parte.reduce((a, b) => a + b, 0);
  for (let i = parte.length - 1; i >= 0 && resto > 0; i--) {
    const cabe = vProdCent[i] - parte[i];
    const poe = Math.min(cabe, resto);
    parte[i] += poe;
    resto -= poe;
  }
  return { total: totalCent / 100, porItem: parte.map((c) => c / 100) };
}

// cStat=391 "Rejeicao: Nao informados os dados do cartao de credito/debito"
// (achado real em produção, 2026-08-25): a SEFAZ exige o grupo <card> em
// TODO detPag com tPag 03 (crédito) ou 04 (débito) — não basta informar
// vPag. tpIntegra=2 ("não integrado", pagamento processado fora da
// integração do PDV com a maquininha — é o caso real deste app, que não
// integra com adquirente nenhuma) dispensa CNPJ da credenciadora e código
// de autorização, que este app nunca captura. tBand é opcional pelo schema
// mesmo com tpIntegra=2, mas mandamos sempre que der pra mapear a bandeira
// (ou "99" Outros como fallback) — mais completo, sem custo de rejeição.
// Bandeiras adicionadas em CARD_BRAND_LABELS (lib/labels.ts, 2026-08-25:
// alelo/sodexo/ticket/vr/cabal) caem de propósito no fallback '99' abaixo —
// não adicionei os códigos numéricos da Nota Técnica 2015/002 pra elas sem
// confirmar contra a tabela oficial (tBand é campo informativo, sem risco
// de rejeição, mas errar o número seria pior que "99 Outros" genérico).
function mapBandeiraParaTBand(brand?: string): string {
  switch (brand) {
    case 'visa': return '01';
    case 'mastercard': return '02';
    case 'amex': return '03';
    case 'elo': return '06';
    case 'hipercard': return '07';
    default: return '99';
  }
}

export interface MontarXmlParams {
  modelo: '55' | '65';
  ambiente: 'homologacao' | 'producao';
  serie: number;
  numero: number;
  emitente: DadosEmitenteNota;
  itens: ItemNota[];
  // Obrigatório pra modelo 55. Pra modelo 65 (NFC-e) é OPCIONAL — pedido
  // real do dono (2026-09-21, confirmado com o Ramon: o cupom do Sertão já
  // deixa o cliente associar CPF/CNPJ no final, "tipo supermercado"): se
  // vier preenchido, gera um <dest> mínimo (só o documento, sem endereço/
  // xNome — ver montarDestNFCe abaixo). Vazio/ausente continua idêntico ao
  // comportamento de sempre (cupom anônimo, sem <dest> nenhum).
  destinatario?: DestinatarioNota;
  // Opcional de propósito: sem isso (chamador antigo, ou venda sem
  // payment_details detalhado), cai no fallback de sempre (Dinheiro, valor
  // igual ao total de produtos) — nunca quebra uma emissão que já
  // funcionava.
  pagamentos?: PagamentoNota[];
  // Taxa de serviço como ITEM PRÓPRIO do cupom (pedido do Ramon, 03/10/2026): a Omie
  // contabiliza a taxa pelo produto 90875 ("Taxa de Serviço (10%)", família TAXAS/DELIVERY);
  // rateada em vOutro nos itens ela vira "Valor Acréscimos" e infla o faturamento de produto.
  // Quando informado E há taxa cobrada (pago > produtos), entra UM item extra no fim com o valor
  // exato da taxa e o vOutro dos itens/total fica 0 — vNF e pagamentos não mudam. Sem este
  // parâmetro (loja sem produto de taxa percentual configurado) vale o rateio antigo.
  taxaServico?: { cProd: string; xProd: string; ncm?: string | null };
  // Contingência offline (2026-09-15): 1 = emissão normal (default), 9 =
  // contingência (SEFAZ/rede inacessível no momento da venda). Repassado
  // pra montarChaveAcesso E pro grupo <ide> do XML — os dois precisam
  // bater, senão a chave de acesso calculada não corresponde ao que o XML
  // declara.
  tpEmis?: number;
  // Desconto da conta em R$ (payment_details.discount.total_desconto), liberado pelo gerente (15/12/2026). Sai como vDesc rateado
  // em cada <det> e no <ICMSTot>; vNF = produtos - desconto + outros. Ausente ou 0: o XML sai idêntico ao de antes.
  desconto?: number;
}

// Código de forma de pagamento da SEFAZ (Nota Técnica 2015/002, grupo
// <detPag>/<tPag>) — 01 Dinheiro, 03 Cartão de Crédito, 04 Cartão de
// Débito, 17 Pagamento Instantâneo (PIX), 90 Sem pagamento (usado só pra
// COURTESY — item de cortesia, sem cobrança real).
// Voucher (forma própria, 15/12/2026): na nota sai como 99 "Outros" com <xPag>Voucher</xPag> (a SEFAZ exige a descrição
// em tPag=99). PENDENTE DE CONFIRMAÇÃO DO CONTADOR: pode ser 12 (Vale Presente) ou 05 (Crédito Loja). É só trocar aqui.
export const TPAG_VOUCHER = '99';
export const XPAG_VOUCHER = 'Voucher';

function mapMetodoParaTPag(method: string): string {
  switch (method) {
    case 'VOUCHER': return TPAG_VOUCHER;
    case 'CREDIT': return '03';
    case 'DEBIT': return '04';
    case 'PIX': return '17';
    case 'COURTESY': return '90';
    case 'CASH':
    default: return '01';
  }
}

// Texto obrigatório em homologação (SEFAZ rejeita sem isso). Pra NFC-e (sem
// <dest>), vai no xProd do primeiro item; pra NF-e, no xNome do <dest> — ver
// histórico em AGENTS.md (2026-08-04) sobre qual campo é o certo pra cada modelo.
const AVISO_HOMOLOGACAO = 'NOTA FISCAL EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL';

// Variante pro <dest>/xNome de NF-e: esse campo tem limite de 60 caracteres
// no schema (diferente do xProd, que tem 120) — a frase acima sozinha já
// tem 65, estouraria o limite mesmo sem concatenar o nome do cliente. Texto
// exato (58 caracteres) é a convenção padrão usada pelas bibliotecas/SEFAZ
// pra esse campo especificamente. Achado real no Task 18 (2026-08-06):
// REPLACE, não append — ver comentário no uso abaixo.
const AVISO_HOMOLOGACAO_XNOME = 'NF-E EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL';

// Escapa entidades XML obrigatórias em qualquer valor de texto livre
// interpolado nos templates abaixo — achado da revisão final de branch
// (2026-08-06): nome de produto com "&" (ex.: "Fish & Chips", comum em
// cardápio) gerava XML malformado, e isso só quebra DEPOIS de
// increment_fiscal_numero_secure já ter consumido um número fiscal real
// (xml-crypto lança ao tentar assinar um XML inválido, ou a SEFAZ rejeita
// por erro de schema). Mesma lição já registrada em lib/print.ts/AGENTS.md
// (incidente de XSS armazenado por falta de escape) — só não tinha sido
// replicada aqui ainda.
function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

// xProd tem limite de 120 caracteres no schema da NFe/NFC-e (contando o
// texto decodificado, não os bytes com entidade escapada).
const XPROD_MAX = 120;

// Achado real no Task 18 (2026-08-06): a SEFAZ REJEITA (cStat=373,
// "Descricao do primeiro item diferente de NOTA FISCAL EMITIDA EM AMBIENTE
// DE HOMOLOGACAO - SEM VALOR FISCAL") se o xProd do primeiro item da NFC-e
// em homologação for o nome do produto CONCATENADO com o aviso — a
// validação exige o texto EXATO, sem nada antes ou depois. Mesma convenção
// de REPLACE (não append) já corrigida pro <dest>/xNome de NF-e acima,
// confirmada ao vivo desta vez pela própria mensagem de rejeição da SEFAZ
// (não é suposição). A versão antiga deste comentário dizia "ganha o aviso
// concatenado" — estava errada, corrigido aqui.
function montarXProd(nomeProduto: string, comAvisoHomologacao: boolean): string {
  if (comAvisoHomologacao) return escapeXml(AVISO_HOMOLOGACAO);
  return escapeXml(nomeProduto.slice(0, XPROD_MAX));
}

// Componentes de data/hora sempre resolvidos em America/Sao_Paulo, nunca a
// partir do horário local do processo Node — achado crítico da revisão
// final de branch (2026-08-06): em dev o servidor já roda com o relógio do
// SO em UTC-3 (Brasil), então `now.getHours()`/etc "pareciam" corretos; na
// Vercel o runtime é UTC, e o código antigo lia um relógio UTC e rotulava
// como "-03:00" — carimbando toda nota ~3h no futuro. A SEFAZ tem
// tolerância apertada pra dhEmi no futuro e rejeita (cStat=703), o que
// quebraria essencialmente 100% das emissões reais em produção sem nunca
// aparecer em teste local. O Brasil não observa mais horário de verão em
// nenhum estado desde 2019, então o offset "-03:00" é fixo o ano inteiro
// pra Bahia (única UF usada hoje neste projeto) — não precisamos calcular
// o offset dinamicamente, só garantir que os COMPONENTES (ano/mês/dia/
// hora/min/seg) venham do fuso certo, não do relógio cru do processo.
// Verificado com `TZ=UTC node -e "..."` simulando o runtime da Vercel,
// inclusive o caso de virada de dia/mês/ano (ex.: 2026-01-01 02:30 UTC =
// 2025-12-31 23:30 em São Paulo) — os componentes saem corretos.
function componentesSaoPaulo(now: Date) {
  const partes = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const get = (tipo: string) => partes.find((p) => p.type === tipo)?.value ?? '00';
  return {
    ano: get('year'),
    mes: get('month'),
    dia: get('day'),
    hora: get('hour'),
    minuto: get('minute'),
    segundo: get('second'),
  };
}

export function montarXmlNota(params: MontarXmlParams): {
  xml: string;
  chave: string;
  infNFeId: string;
  valorTotalComTaxa: number;
  // Exposto porque o QR Code de contingência (modo offline, NT 2015/002)
  // precisa do DIA da emissão na fórmula do hash — e esse dhEmi é gerado
  // aqui dentro (fuso de São Paulo), não pelo chamador. Reparsear o XML pra
  // recuperá-lo seria frágil.
  dhEmi: string;
} {
  const { modelo, ambiente, serie, numero, emitente, itens, destinatario, pagamentos, tpEmis } = params;
  if (!itens.length) throw new Error('Nota sem itens.');
  if (modelo === '55' && !destinatario) throw new Error('NF-e (modelo 55) exige destinatário.');

  const tpAmb = ambiente === 'homologacao' ? 2 : 1;
  const now = new Date();
  const { ano, mes, dia, hora, minuto, segundo } = componentesSaoPaulo(now);
  const anoMes = ano.slice(2) + mes;

  const { chave, cNF } = montarChaveAcesso({
    cUF: emitente.cUF,
    anoMes,
    cnpj: emitente.cnpj,
    modelo,
    serie,
    numero,
    tpEmis: tpEmis ?? 1,
  });

  const dhEmi = `${ano}-${mes}-${dia}T${hora}:${minuto}:${segundo}-03:00`;

  const infNFeId = `NFe${chave}`;

  // Contingência (tpEmis != 1): o schema da NFe 4.00 exige o par
  // <dhCont>/<xJust> no fim do grupo <ide> (campos B28/B29, logo depois de
  // <verProc> e antes de </ide> — a ordem importa, XSD é sequence). Sem eles
  // a SEFAZ rejeita o documento com cStat=225 na validação de schema.
  //
  // <dhCont> = instante em que a contingência começou. Este sistema não
  // rastreia "início de indisponibilidade" em lugar nenhum: a contingência
  // nasce exatamente da tentativa online que acabou de falhar, então o
  // próprio dhEmi desta nota é o instante correto e defensável.
  //
  // <xJust> tem minLength 15 / maxLength 256 no schema. Texto fixo em ASCII
  // puro (sem acento), mesma convenção de AVISO_HOMOLOGACAO acima — evita
  // qualquer questão de escape/encoding num campo que a SEFAZ lê e guarda.
  const XJUST_CONTINGENCIA = 'Falha de comunicacao com o servico de autorizacao da SEFAZ.';
  const contingenciaIde =
    (tpEmis ?? 1) !== 1 ? `<dhCont>${dhEmi}</dhCont><xJust>${XJUST_CONTINGENCIA}</xJust>` : '';

  let vProdTotal = 0;
  for (const item of itens) {
    vProdTotal += Number((item.qCom * item.vUnCom).toFixed(2));
  }
  // Desconto da conta rateado nos itens; o que passar dos produtos já saiu da taxa (ver ratearDescontoNosItens).
  const descontoRateado = ratearDescontoNosItens(itens, params.desconto);
  const descontoNota = descontoRateado.total;

  // NFC-e (modelo 65): documento opcional do consumidor, sem endereço/xNome.
  // `indIEDest` é OBRIGATÓRIO no <dest> pelo schema NF-e 4.00 (TNFe/dest),
  // e pra NFC-e é sempre 9 (não contribuinte) — sem ele a SEFAZ rejeita com
  // cStat=225 "Falha no Schema XML (Elemento: .../infNFe/dest/)", achado
  // real em homologação no Sertão (2026-09-22). Doc vazio continua sem
  // <dest> nenhum (cupom anônimo).
  const destDocNFCe = modelo === '65' ? (destinatario?.cpfCnpj ?? '').replace(/\D/g, '') : '';
  // xNome: com CPF/CNPJ informado o cupom não pode dizer "CONSUMIDOR NAO IDENTIFICADO" (Ramon, 29/09: "botei o CPF
  // e saiu não identificado"). Sem nome digitado (padrão "Consumidor") vai "CONSUMIDOR". Campo opcional do schema,
  // vem entre o documento e o indIEDest.
  const nomeDestNFCe = (() => {
    const n = (destinatario?.nome ?? '').trim();
    return escapeXml((n && n.toLowerCase() !== 'consumidor' ? n : 'CONSUMIDOR').slice(0, 60));
  })();
  const destXmlNFCe = destDocNFCe
    ? `<dest><${destDocNFCe.length === 14 ? 'CNPJ' : 'CPF'}>${destDocNFCe}</${destDocNFCe.length === 14 ? 'CNPJ' : 'CPF'}><xNome>${nomeDestNFCe}</xNome><indIEDest>9</indIEDest></dest>`
    : '';

  const destXml = modelo === '55' && destinatario
    ? (() => {
        const doc = destinatario.cpfCnpj.replace(/\D/g, '');
        const tagDoc = doc.length === 14 ? 'CNPJ' : 'CPF';
        // Achado da revisão final de branch (2026-08-06), confirmado ao
        // testar de verdade no Task 18: a convenção correta da SEFAZ pra
        // homologação de NF-e é SUBSTITUIR xNome do destinatário pelo aviso
        // fixo, não concatenar com o nome real — diferente da NFC-e (sem
        // <dest>), que usa o xProd do primeiro item pra isso (ver acima).
        // A versão antiga concatenava `${nome} - ${AVISO_HOMOLOGACAO}` sem
        // truncar, estourando o limite de 60 caracteres do schema (o aviso
        // de xProd sozinho já tem 65) e rejeitando com cStat=225 "Falha no
        // Schema XML" antes mesmo de chegar em regra de negócio.
        const xNome = escapeXml(tpAmb === 2 ? AVISO_HOMOLOGACAO_XNOME : destinatario.nome);
        // Achado real no Task 18 (2026-08-06): a SEFAZ-BA (infra própria,
        // usada pro modelo 55 — ver lib/fiscal/soap.ts) rejeita com
        // cStat=719 "NF-e sem a identificação do destinatario" um <dest>
        // SEM <enderDest>, mesmo com CNPJ/CPF+xNome corretamente
        // preenchidos — apesar do texto da mensagem sugerir "identificação"
        // genérica, na prática é especificamente a ausência de endereço (a
        // doc nacional documenta um cStat=726 mais específico pra esse
        // caso, mas a SEFAZ-BA não usa ele aqui — mesma classe de
        // divergência de UF já registrada em AGENTS.md pro cStat=495).
        // Confirmado ao vivo: o MESMO XML, só acrescido de <enderDest>,
        // autoriza (cStat=100). Como `DestinatarioNota` não captura endereço
        // real do cliente (limitação conhecida, documentada em AGENTS.md —
        // era considerada só um problema de geração de DANFE, agora sabemos
        // que também bloqueia a TRANSMISSÃO em si pra SEFAZ-BA/modelo 55),
        // usamos o endereço do próprio EMITENTE como placeholder
        // fictício — mesmo princípio de "obviamente fictício mas
        // schema-válido" já usado no aviso de homologação: preenche o
        // requisito estrutural sem inventar um endereço que pareça real, e
        // usa um cMun (código IBGE) que já sabemos válido, evitando o risco
        // de um município inventado gerar uma rejeição nova.
        const enderDestXml =
          `<enderDest><xLgr>${escapeXml(emitente.logradouro)}</xLgr><nro>${escapeXml(emitente.numero)}</nro>` +
          `<xBairro>${escapeXml(emitente.bairro)}</xBairro><cMun>${emitente.cMun}</cMun>` +
          `<xMun>${escapeXml(emitente.municipio)}</xMun><UF>${emitente.uf}</UF><CEP>${emitente.cep}</CEP>` +
          `<cPais>1058</cPais><xPais>BRASIL</xPais></enderDest>`;
        return `<dest><${tagDoc}>${doc}</${tagDoc}><xNome>${xNome}</xNome>${enderDestXml}<indIEDest>9</indIEDest></dest>`;
      })()
    : destXmlNFCe;

  // autXML antes de det (ordem do schema — ver AGENTS.md, "autXML depois de
  // pag dá cStat=225 Falha no Schema XML"). Só entra se a loja configurou um
  // CNPJ de escritório de contabilidade; senão a BA aceita sem esse grupo
  // pra quem não é obrigado (confirmar caso a caso — ver cStat=486 no histórico).
  const autXmlXml = emitente.autXmlCnpj ? `<autXML><CNPJ>${emitente.autXmlCnpj}</CNPJ></autXML>` : '';

  // Achado real (WhatsApp do Ramon, 2026-08-24, venda real de teste na Mesa
  // 6): `<pag>` sempre saía "Dinheiro" hardcoded, e a taxa de serviço (10%)
  // nunca entrava no documento fiscal de jeito nenhum. Confirmado com o
  // Ramon que ela DEVE entrar. Caminho usado: `vOutro` ("Outras Despesas
  // Acessórias" — grupo padrão do schema da NFe/NFC-e, já existia zerado
  // aqui) — é o campo correto pra um valor cobrado do cliente que não é
  // mercadoria (não tem ICMS/CFOP de produto próprio, é taxa de serviço pro
  // estabelecimento/equipe), diferente de inflar `vProd`/`det` como se fosse
  // mais um item vendido. `vOutro` é derivado do que os métodos de
  // pagamento realmente somam MENOS o valor de produto (nunca um campo novo
  // pra manter em sincronia à parte) — se um dia a regra de taxa de serviço
  // mudar (loja não cobra, cliente removeu, % diferente), este cálculo
  // segue automaticamente, sem precisar mexer aqui.
  let pagXml: string;
  let vOutro = 0;
  if (pagamentos && pagamentos.length > 0) {
    const { lista: pagosReais, vOutro: vOutroPag } = pagamentosDoXml(pagamentos, vProdTotal, descontoNota);
    if (pagosReais.length === 1 && pagosReais[0].method === 'COURTESY') {
      // Venda inteira em cortesia — sem pagamento real algum, sem taxa.
      pagXml = `<pag><detPag><indPag>0</indPag><tPag>90</tPag><vPag>${(vProdTotal - descontoNota).toFixed(2)}</vPag></detPag></pag>`;
    } else {
      vOutro = vOutroPag;
      const detPags = pagosReais
        .map((p) => {
          // O último método já absorve o resto de arredondamento em pagamentosDoXml.
          const vPagItem = p.amount;
          const tPag = mapMetodoParaTPag(p.method);
          // Achado real (rejeição cStat=391, venda ao vivo 2026-08-27): a
          // Nota Técnica 2025.001 (vigente desde 01/09/2025) tornou o grupo
          // <card> obrigatório também pra tPag=17 (PIX), não só cartão
          // (03/04) — antes disso a exigência de PIX era opcional por UF, e
          // o código só cobria cartão. `tBand` (bandeira do cartão) não
          // existe pra PIX — só entra no grupo quando é cartão de verdade;
          // incluir uma bandeira falsa aqui seria pior que omitir. `cnpj`/
          // `cAut` (dados da operadora/autorização) só são exigidos quando
          // `tpIntegra=1` (pagamento integrado ao automação da loja) — como
          // não temos integração real com operadora/PSP nenhuma (nem de
          // cartão nem de PIX), `tpIntegra=2` ("não integrado") é o valor
          // correto e dispensa esses dois campos, mesmo princípio já usado
          // pro cartão.
          const cardXml = tPag === '03' || tPag === '04'
            ? `<card><tpIntegra>2</tpIntegra><tBand>${mapBandeiraParaTBand(p.brand)}</tBand></card>`
            : tPag === '17'
              ? `<card><tpIntegra>2</tpIntegra></card>`
              : '';
          // tPag=99 exige <xPag> (descrição do meio de pagamento) logo depois do tPag.
          const xPagXml = tPag === '99' ? `<xPag>${XPAG_VOUCHER}</xPag>` : '';
          return `<detPag><indPag>0</indPag><tPag>${tPag}</tPag>${xPagXml}<vPag>${vPagItem.toFixed(2)}</vPag>${cardXml}</detPag>`;
        })
        .join('');
      pagXml = `<pag>${detPags}</pag>`;
    }
  } else {
    // Fallback: sem payment_details detalhado (venda antiga, ou chamador
    // que ainda não passa `pagamentos`) — mesmo comportamento de sempre,
    // sem taxa de serviço (não há como saber quanto foi cobrado).
    pagXml = `<pag><detPag><indPag>0</indPag><tPag>01</tPag><vPag>${(vProdTotal - descontoNota).toFixed(2)}</vPag></detPag></pag>`;
  }
  const vNF = (vProdTotal - descontoNota + vOutro).toFixed(2);

  // Taxa como item próprio: tira o valor do vOutro (rateio) e vira um <det> no fim.
  const taxaComoItem = params.taxaServico && vOutro > 0 ? vOutro : 0;
  if (taxaComoItem > 0) vOutro = 0;

  // cStat=604 "Total do vOutro difere do somatorio dos itens" (achado real em
  // produção, loja "O Sertão Vai Virar Mar", 2026-08-25): a SEFAZ exige que a
  // soma do `vOutro` de cada `det/prod` bata com o `vOutro` do total
  // (`ICMSTot`) — não basta declarar só o total. `vOutro` calculado acima é
  // distribuído proporcionalmente ao `vProd` de cada item; o último item
  // absorve o resto do arredondamento, mesmo princípio já usado em `detPag`.
  let vOutroAcumulado = 0;
  const detXml = itens
    .map((item, i) => {
      const vProd = Number((item.qCom * item.vUnCom).toFixed(2));
      const vOutroItem = i === itens.length - 1
        ? Number((vOutro - vOutroAcumulado).toFixed(2))
        : Number((vOutro * (vProdTotal > 0 ? vProd / vProdTotal : 0)).toFixed(2));
      vOutroAcumulado += vOutroItem;
      const xProd = montarXProd(item.xProd, tpAmb === 2 && i === 0 && modelo === '65');
      return (
        `<det nItem="${i + 1}"><prod><cProd>${escapeXml(item.cProd)}</cProd><cEAN>SEM GTIN</cEAN><xProd>${xProd}</xProd>` +
        `<NCM>${item.ncm}</NCM><CFOP>${item.cfop ?? '5102'}</CFOP><uCom>UN</uCom>` +
        `<qCom>${item.qCom.toFixed(4)}</qCom><vUnCom>${item.vUnCom.toFixed(10)}</vUnCom>` +
        `<vProd>${vProd.toFixed(2)}</vProd><cEANTrib>SEM GTIN</cEANTrib><uTrib>UN</uTrib>` +
        `<qTrib>${item.qCom.toFixed(4)}</qTrib><vUnTrib>${item.vUnCom.toFixed(10)}</vUnTrib>` +
        (descontoRateado.porItem[i] > 0 ? `<vDesc>${descontoRateado.porItem[i].toFixed(2)}</vDesc>` : '') +
        (vOutroItem > 0 ? `<vOutro>${vOutroItem.toFixed(2)}</vOutro>` : '') +
        `<indTot>1</indTot></prod>` +
        `<imposto><ICMS><ICMSSN102><orig>0</orig><CSOSN>${emitente.cstCsosnPadrao}</CSOSN></ICMSSN102></ICMS>` +
        `<PIS><PISNT><CST>${emitente.cstPisPadrao}</CST></PISNT></PIS>` +
        `<COFINS><COFINSNT><CST>${emitente.cstCofinsPadrao}</CST></COFINSNT></COFINS></imposto></det>`
      );
    })
    .join('');

  const detTaxaXml = taxaComoItem > 0 && params.taxaServico
    ? (() => {
        const t = params.taxaServico!;
        const vTaxa = taxaComoItem.toFixed(2);
        return (
          `<det nItem="${itens.length + 1}"><prod><cProd>${escapeXml(t.cProd)}</cProd><cEAN>SEM GTIN</cEAN><xProd>${escapeXml(t.xProd)}</xProd>` +
          `<NCM>${(t.ncm || '00000000').replace(/\D/g, '').padEnd(8, '0').slice(0, 8)}</NCM><CFOP>5102</CFOP><uCom>UN</uCom>` +
          `<qCom>1.0000</qCom><vUnCom>${Number(vTaxa).toFixed(10)}</vUnCom>` +
          `<vProd>${vTaxa}</vProd><cEANTrib>SEM GTIN</cEANTrib><uTrib>UN</uTrib>` +
          `<qTrib>1.0000</qTrib><vUnTrib>${Number(vTaxa).toFixed(10)}</vUnTrib>` +
          `<indTot>1</indTot></prod>` +
          `<imposto><ICMS><ICMSSN102><orig>0</orig><CSOSN>${emitente.cstCsosnPadrao}</CSOSN></ICMSSN102></ICMS>` +
          `<PIS><PISNT><CST>${emitente.cstPisPadrao}</CST></PISNT></PIS>` +
          `<COFINS><COFINSNT><CST>${emitente.cstCofinsPadrao}</CST></COFINSNT></COFINS></imposto></det>`
        );
      })()
    : '';

  const nfeXml =
    `<NFe xmlns="http://www.portalfiscal.inf.br/nfe"><infNFe Id="${infNFeId}" versao="4.00">` +
    `<ide><cUF>${emitente.cUF}</cUF><cNF>${cNF}</cNF><natOp>VENDA AO CONSUMIDOR</natOp><mod>${modelo}</mod>` +
    `<serie>${serie}</serie><nNF>${numero}</nNF><dhEmi>${dhEmi}</dhEmi><tpNF>1</tpNF>` +
    `<idDest>${destinatario ? 1 : 1}</idDest><cMunFG>${emitente.cMun}</cMunFG>` +
    `<tpImp>${modelo === '65' ? 4 : 1}</tpImp><tpEmis>${tpEmis ?? 1}</tpEmis><cDV>${chave.slice(-1)}</cDV>` +
    `<tpAmb>${tpAmb}</tpAmb><finNFe>1</finNFe><indFinal>1</indFinal><indPres>1</indPres>` +
    `<procEmi>0</procEmi><verProc>ntb-vendas-1.0</verProc>${contingenciaIde}</ide>` +
    `<emit><CNPJ>${emitente.cnpj}</CNPJ><xNome>${escapeXml(emitente.razaoSocial)}</xNome>` +
    `<enderEmit><xLgr>${escapeXml(emitente.logradouro)}</xLgr><nro>${escapeXml(emitente.numero)}</nro><xBairro>${escapeXml(emitente.bairro)}</xBairro>` +
    `<cMun>${emitente.cMun}</cMun><xMun>${escapeXml(emitente.municipio)}</xMun><UF>${emitente.uf}</UF><CEP>${emitente.cep}</CEP>` +
    `<cPais>1058</cPais><xPais>BRASIL</xPais>` +
    (emitente.telefone ? `<fone>${emitente.telefone.replace(/\D/g, '')}</fone>` : '') +
    `</enderEmit><IE>${emitente.ie}</IE><CRT>1</CRT></emit>` +
    destXml +
    autXmlXml +
    detXml +
    detTaxaXml +
    `<total><ICMSTot><vBC>0.00</vBC><vICMS>0.00</vICMS><vICMSDeson>0.00</vICMSDeson><vFCP>0.00</vFCP>` +
    `<vBCST>0.00</vBCST><vST>0.00</vST><vFCPST>0.00</vFCPST><vFCPSTRet>0.00</vFCPSTRet><vProd>${(vProdTotal + taxaComoItem).toFixed(2)}</vProd>` +
    `<vFrete>0.00</vFrete><vSeg>0.00</vSeg><vDesc>${descontoNota.toFixed(2)}</vDesc><vII>0.00</vII><vIPI>0.00</vIPI>` +
    `<vIPIDevol>0.00</vIPIDevol><vPIS>0.00</vPIS><vCOFINS>0.00</vCOFINS><vOutro>${vOutro.toFixed(2)}</vOutro>` +
    `<vNF>${vNF}</vNF></ICMSTot></total><transp><modFrete>9</modFrete></transp>` +
    pagXml +
    // Grupo opcional pelo schema, mas exigido na prática por `nfe-danfe-pdf`
    // (lib/fiscal/pdf.ts) — sem ele, a lib quebra tentando ler
    // `infAdic.infCpl` de um `infAdic` undefined. `infCpl` vazio (string
    // zero-length) é rejeitado pela SEFAZ (cStat=225, minLength do schema),
    // por isso um texto fixo não-vazio em vez de string vazia.
    // Achado real (WhatsApp do usuário, 2026-08-27, venda ao vivo na loja "O
    // Sertão Vai Virar Mar"): `vOutro` sempre foi cobrado corretamente (ver
    // comentário acima), mas nunca aparecia ESCRITO em lugar nenhum legível
    // do documento — só um valor solto no schema, invisível pra quem lê o
    // DANFE/cupom impresso. `infCpl` (Informações Complementares, já
    // obrigatório pra nfe-danfe-pdf não quebrar, ver comentário abaixo) é o
    // lugar certo pra isso: texto livre, sempre visível no documento
    // impresso. Só aparece quando há taxa de verdade (`vOutro > 0`) — nota
    // sem taxa de serviço mantém o texto fixo de sempre, sem essa linha.
    `<infAdic><infCpl>Documento emitido pelo sistema NTB Vendas.${vOutro > 0 ? ` Inclui taxa de servico opcional de R$ ${vOutro.toFixed(2)}.` : ''}</infCpl></infAdic>` +
    `</infNFe></NFe>`;

  return { xml: nfeXml, chave, infNFeId, valorTotalComTaxa: Number(vNF), dhEmi };
}
