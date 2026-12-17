export const ROLE_LABELS: Record<string, string> = {
    owner: 'Dono / Gerente',
    manager: 'Gerente',
    waiter: 'Garçom',
    cook: 'Cozinheiro',
    attendant: 'Atendente',
    kitchen: 'Cozinha',
    bar: 'Bar',
    // Módulo Caixa (Task 4, plano 2026-08-22-perfis-de-loja-e-caixa) — papel
    // novo, além da permissão `caixa` em si (StoreUserPermissions). Um
    // usuário pode ter role='cashier' com a permissão 'caixa' marcada, ou
    // (menos comum) qualquer outro role com a permissão marcada à parte —
    // o role aqui é só rótulo/organização, quem decide poder de finalizar é
    // sempre a permissão (ver lib/storeModules.ts, canFinalizeBill).
    cashier: 'Caixa',
    // Modo Aberto (30/09): conta que fica logada no computador; só Mesas, e cada
    // pedido é confirmado com a senha de quem está lançando.
    open: 'Aberto (só mesas)',
};

export const getRoleLabel = (role: string): string => ROLE_LABELS[role] || role;

export const TABLE_STATUS_LABELS: Record<string, string> = {
    available: 'Livre',
    occupied: 'Ocupada',
    waiting_bill: 'Pediu Conta',
    blocked: 'Bloqueada',
    closed: 'Fechada',
    standby: 'Aguardando pagamento',
};

export const getTableStatusLabel = (status: string): string => TABLE_STATUS_LABELS[status] || status;

// Jurisdicao de mesas por garcom (Task 3, migration 049) — texto do badge
// mostrado numa mesa fora da area atribuida ao usuario logado (TablesView).
export const TABLE_OUT_OF_JURISDICTION_LABEL = 'Fora da sua área';

export const PAYMENT_METHOD_LABELS: Record<string, string> = {
    CREDIT: 'Crédito',
    DEBIT: 'Débito',
    PIX: 'PIX',
    CASH: 'Dinheiro',
    COURTESY: 'Cortesia',
    // Voucher é forma de pagamento própria (não é cortesia): entra no faturamento. App antigo não conhece e mostra o código cru.
    VOUCHER: 'Voucher',
    MULTIPLE: 'Dividido',
};

export const getPaymentMethodLabel = (method?: string | null): string =>
    method ? (PAYMENT_METHOD_LABELS[method] || method) : 'Não especificado';

// Motivo da cortesia (migration 214, pedido da Taise/grupo Donana, 11/12/2026). A forma de pagamento continua COURTESY
// (sem nota, fora do faturamento, mesma baixa de estoque); o motivo só separa os valores no fechamento e nos relatórios.
// Pagamento sem motivo (app antigo) conta como CORTESIA. Voucher NÃO é motivo de cortesia: é a forma própria VOUCHER
// (decisão do Joaquim, 15/12/2026). Consumo sócios grava também o nome do sócio (`partner_name`) na forma.
export const COURTESY_REASON_LABELS: Record<string, string> = {
    CORTESIA: 'Cortesia',
    SOCIOS: 'Consumo sócios',
};
export const COURTESY_REASONS = ['CORTESIA', 'SOCIOS'] as const;
export const getCourtesyReasonLabel = (reason?: string | null): string =>
    COURTESY_REASON_LABELS[reason || 'CORTESIA'] || reason || 'Cortesia';
/** Rótulo de uma forma de pagamento já lançada: cortesia mostra o motivo (Consumo sócios); sócio vem com o nome. */
export const getPaymentEntryLabel = (p: { method?: string | null; courtesy_reason?: string | null; partner_name?: string | null }): string => {
    if (p.method !== 'COURTESY') return getPaymentMethodLabel(p.method);
    const base = getCourtesyReasonLabel(p.courtesy_reason);
    return p.courtesy_reason === 'SOCIOS' && p.partner_name ? `${base}: ${p.partner_name}` : base;
};
/** Botões da tela de pagamento: Consumo sócios é cortesia com motivo; Voucher é forma própria. */
export const metodoDoBotaoDePagamento = (id: string): { method: string; courtesy_reason?: string } =>
    id === 'COURTESY_SOCIOS' ? { method: 'COURTESY', courtesy_reason: 'SOCIOS' }
    : id === 'COURTESY' ? { method: 'COURTESY', courtesy_reason: 'CORTESIA' }
    : { method: id };

// Bandeiras de cartão (Task 4, módulo Caixa) — catálogo fechado, mesmo
// princípio de PRODUCT_TAGS abaixo: evita texto livre no comprovante
// impresso (que já é obrigado a escapar campo livre, ver lib/print.ts) e
// mantém consistência visual no modal de pagamento e no relatório de vendas.
// Só se aplica a CREDIT/DEBIT — PIX/CASH/COURTESY nunca têm bandeira.
// Achado real (reunião com o Ramon, 2026-08-25): "tem refeição, tem uma
// série de cartões aí" — o catálogo só tinha as 5 bandeiras de crédito/
// débito mais comuns, sem nenhum vale-refeição/alimentação (Alelo, Sodexo,
// Ticket, VR), que na prática também são lançados como CREDIT/DEBIT no
// caixa deste app (não é um método de pagamento à parte, só uma bandeira
// diferente). Ver mapBandeiraParaTBand (lib/fiscal/xml.ts) — bandeira nova
// sem código SEFAZ confirmado cai no fallback seguro "99 Outros", nunca
// bloqueia a nota.
export const CARD_BRAND_LABELS: Record<string, string> = {
    visa: 'Visa',
    mastercard: 'Mastercard',
    elo: 'Elo',
    amex: 'Amex',
    hipercard: 'Hipercard',
    alelo: 'Alelo',
    sodexo: 'Sodexo',
    ticket: 'Ticket',
    vr: 'VR',
    cabal: 'Cabal',
    outro: 'Outra',
};

// Maquininhas (adquirentes) que uma loja pode marcar em stores.maquininhas (migration 195). O caixa escolhe a maquininha em cada
// pagamento de cartão e o Norte ERP usa isso para lançar o título na conta certa do Omie. Catálogo fechado, nunca texto livre.
export const MAQUININHA_LABELS: Record<string, string> = {
    getnet: 'GetNet',
    rede: 'Rede',
    cielo: 'Cielo',
    stone: 'Stone',
    pagseguro: 'PagSeguro',
    mercadopago: 'Mercado Pago',
    sumup: 'SumUp',
};

export const getMaquininhaLabel = (acquirer?: string | null): string =>
    acquirer ? (MAQUININHA_LABELS[acquirer] || acquirer) : '';

export const getCardBrandLabel = (brand?: string | null): string =>
    brand ? (CARD_BRAND_LABELS[brand] || brand) : '';

// Chave "CREDIT|visa" (ou "DEBIT|" sem bandeira) de totals_by_card (migration 147).
// Segue a folha de caixa em papel do Sertão: Visa crédito / Electron (Visa débito),
// Mastercard crédito / Maestro (Master débito), Elo crédito / Elo débito e os
// tickets (Alelo, Sodexo, Ticket, VR) sozinhos, sem "crédito/débito".
const VALE_BRANDS = ['alelo', 'sodexo', 'ticket', 'vr'];
export const getCardTotalLabel = (key: string): string => {
    const [method, brand] = key.split('|');
    const debito = method === 'DEBIT';
    if (!brand) return `${debito ? 'Débito' : 'Crédito'} (sem bandeira)`;
    if (VALE_BRANDS.includes(brand)) return getCardBrandLabel(brand);
    if (debito && brand === 'visa') return 'Electron (Visa débito)';
    if (debito && brand === 'mastercard') return 'Maestro (Master débito)';
    return `${getCardBrandLabel(brand)} ${debito ? 'débito' : 'crédito'}`;
};

// Catalogo fixo de etiquetas/badges de produto (migration 019). Armazenado
// como products.tags (text[]) com essas chaves; a UI (lojista e cliente) so'
// oferece este catalogo, nunca texto livre — consistencia visual. Ver
// AGENTS.md (secao cardapio-que-vende). PRODUCT_TAGS e' a fonte unica: o
// seletor de tags do lojista e a exibicao de badges no cardapio leem daqui.
export const PRODUCT_TAGS: Record<string, { label: string; emoji: string }> = {
    picante:      { label: 'Picante',      emoji: '🌶️' },
    vegano:       { label: 'Vegano',       emoji: '🌱' },
    vegetariano:  { label: 'Vegetariano',  emoji: '🥬' },
    sem_gluten:   { label: 'Sem Glúten',   emoji: '🌾' },
    sem_lactose:  { label: 'Sem Lactose',  emoji: '🥛' },
    novo:         { label: 'Novo',         emoji: '✨' },
    da_casa:      { label: 'Da Casa',      emoji: '⭐' },
    // Alergênicos (2026-10-04): prefixo `alergia_`. Aparecem como selo no cardápio e em destaque
    // na comanda impressa da cozinha (lib/print.ts, campo `alergenicos`).
    alergia_gluten:        { label: 'Contém glúten',        emoji: '⚠️' },
    alergia_lactose:       { label: 'Contém lactose',       emoji: '⚠️' },
    alergia_frutos_do_mar: { label: 'Contém frutos do mar', emoji: '⚠️' },
    alergia_amendoim:      { label: 'Contém amendoim',      emoji: '⚠️' },
    alergia_castanhas:     { label: 'Contém castanhas',     emoji: '⚠️' },
    alergia_ovo:           { label: 'Contém ovo',           emoji: '⚠️' },
};

// Rótulos dos alergênicos de um produto (tags com prefixo `alergia_`), na ordem do catálogo.
export const getAllergenLabels = (tags?: string[] | null): string[] =>
    Object.keys(PRODUCT_TAGS).filter((k) => k.startsWith('alergia_') && (tags ?? []).includes(k)).map((k) => PRODUCT_TAGS[k].label.replace(/^Contém /, ''));

// {label, emoji} de uma chave de tag, com fallback pra chave crua (mesmo
// principio dos getters de enum acima: nunca deixar valor cru vazar pra tela
// sem um formato previsivel). Tag desconhecida (ex.: removida do catalogo mas
// ainda gravada num produto antigo) volta como label = a propria chave e sem
// emoji, em vez de quebrar a UI.
export const getTagDisplay = (tag: string): { label: string; emoji: string } =>
    PRODUCT_TAGS[tag] || { label: tag, emoji: '' };

export const getTagLabel = (tag: string): string => getTagDisplay(tag).label;

// Extrai o nome do cliente de `order_items.notes` — createOrder (lib/api.ts)
// prefixa a observação do item com "[Nome do cliente]" quando o pedido vem
// do cardápio QR (nunca uma coluna própria, ver create_order_secure). Antes
// só existia como função local dentro de KdsView (usada pro ticket de
// cozinha/bar); movida pra cá porque TablesView (comanda da mesa) também
// precisa — achado real (reunião com o Ramon, 2026-08-25): o nome do
// cliente nunca aparecia na comanda quando a mesa tinha pedidos de pessoas
// diferentes, porque só o item lançado pelo GARÇOM (added_by_role/
// added_by_name, migration 053) tinha um badge de atribuição; o nome do
// cliente, embutido em `notes`, nunca era extraído nem mostrado ali.
export const parseItemNote = (fullNote: string): { client: string | null; observation: string } => {
    if (!fullNote) return { client: null, observation: '' };
    const match = fullNote.match(/^\[(.*?)\]\s*(.*)$/);
    if (match) {
        // Legado: linhas gravadas como `[Nome] [Nome] obs` (prefixo duplicado)
        // renderizam como `obs`.
        return { client: match[1], observation: match[2].replace(/^(\[[^\]]*\]\s*)+/, '').trim() };
    }
    return { client: null, observation: fullNote.trim() };
};

// Nome que vai no papel da cozinha/bar (24/10/2026, ODARA: "quando o garçom faz o pedido imprime Cliente: <nome do
// garçom>; deixe só a mesa"). Só sai o nome que o CLIENTE digitou no QR (added_by_role 'cliente') e o do balcão;
// pedido lançado pela equipe na mesa sai só com a mesa.
export const clienteNoTicket = (
    item: { notes?: string | null; added_by_role?: string | null },
    orderType?: string | null,
    customerName?: string | null,
): string | null => {
    const doBalcao = orderType === 'counter';
    const nome = parseItemNote(item.notes || '').client;
    if (item.added_by_role === 'cliente') return nome;
    return doBalcao ? (nome || customerName || null) : null;
};

// Função e nome de quem lançou, para o papel da cozinha/bar (24/10/2026, ODARA: "é para aparecer garçom ou caixa ou
// gerente e o nome da pessoa"): "Garçom: Talislane Silva". Pedido do cliente pelo QR não entra aqui (sai "Cliente: nome"
// em clienteNoTicket). A função vem do cadastro da equipe pelo nome; sem achar a pessoa, item da equipe sai como Garçom.
// O banco faz o mesmo para aparelho com app antigo (migration 187).
export const funcaoNoTicket = (
    item: { notes?: string | null; added_by_role?: string | null; added_by_name?: string | null },
    funcaoPorNome?: Map<string, string>,
): string | null => {
    if (item.added_by_role === 'cliente') return null;
    const nome = (item.added_by_name || parseItemNote(item.notes || '').client || '').trim();
    if (!nome) return item.added_by_role === 'garcom' ? 'Garçom' : null;
    const funcao = funcaoPorNome?.get(nome.toLowerCase());
    const rotulo = !funcao ? 'Garçom' : funcao === 'owner' ? 'Gerente' : funcao === 'universal' ? 'Equipe' : getRoleLabel(funcao);
    return `${rotulo}: ${nome}`;
};

// Nome de exibição de um item de PEDIDO (histórico/impressão/KDS), com
// adicionais entre parênteses — nunca travessão (regra do projeto).
// Formato: "Pizza Marguerita (Catupiry)" ou, com múltiplos adicionais,
// "Pizza Quatro Queijos (Catupiry, Bacon Extra)".
// Produto "A ou B ..." com a escolha feita (24/10/2026, ODARA: no papel saía "Acarajé ou Abará + 8 bolinhos de acarajé";
// tem que sair só "8 bolinhos de acarajé"). A escolha que cita A ou B vira o nome: igual a A/B troca a dupla
// ("Moqueca ou Ensopado de Camarão" + "Moqueca" = "Moqueca de Camarão"); senão a escolha inteira substitui a dupla
// ("Acarajé ou Abará" + "8 bolinhos de acarajé" = "8 bolinhos de acarajé"). As outras opções continuam como adicionais.
const semAcento = (t: string) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
export const nomeComEscolha = (
    nomeProduto: string,
    opcoes: { name: string }[],
): { nome: string; adicionais: { name: string }[] } => {
    const m = nomeProduto.match(/^(.+?) ou (\S+)(.*)$/i);
    if (!m) return { nome: nomeProduto, adicionais: opcoes };
    const [, a, b, resto] = m;
    const idx = opcoes.findIndex((o) => { const n = semAcento(o.name || ''); return n.includes(semAcento(a)) || n.includes(semAcento(b)); });
    if (idx < 0) return { nome: nomeProduto, adicionais: opcoes };
    const escolha = opcoes[idx].name.trim();
    const n = semAcento(escolha);
    const nome = n === semAcento(a) || n === semAcento(b) ? `${escolha}${resto}` : `${escolha.charAt(0).toUpperCase()}${escolha.slice(1)}${resto}`;
    return { nome, adicionais: opcoes.filter((_, i) => i !== idx) };
};

export const getOrderItemDisplayName = (
    item: { product?: { name: string } | null; selected_options?: { name: string }[] | null },
    fallback = 'Produto Indisponível',
): string => {
    const { nome, adicionais } = nomeComEscolha(item.product?.name || fallback, item.selected_options || []);
    return adicionais.length > 0 ? `${nome} (${adicionais.map(o => o.name).join(', ')})` : nome;
};

// Nome de exibição de um item do CARRINHO (antes de virar pedido), mesmo
// formato de getOrderItemDisplayName ("Produto (Adicional1, Adicional2)"),
// mas pro shape de CartItem/SelectedOption — que tem group_id/option_id
// além de name/price_delta, ao contrário de OrderItem.selected_options
// (snapshot pós-pedido, só name/price_delta, sem ids). Ver a nota de
// assimetria proposital em types/index.ts (comentário de SelectedOption):
// são estágios de vida diferentes do mesmo dado, por isso duas funções em
// vez de uma só reaproveitada.
export const getCartItemDisplayName = (
    item: { product?: { name: string } | null; selectedOptions?: { name: string }[] | null },
    fallback = 'Produto Indisponível',
): string => {
    const base = item.product?.name || fallback;
    const opts = item.selectedOptions || [];
    return opts.length > 0 ? `${base} (${opts.map(o => o.name).join(', ')})` : base;
};
