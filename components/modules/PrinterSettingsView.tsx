'use client';

// Aba "Impressão" (2026-08-27, pedido direto do dono: teste na loja no
// dia seguinte com o sistema de impressão). Ver AGENTS.md, seção
// "Impressão" e migration 061.
//
// O QUE JÁ EXISTIA antes desta tela (não duplicado aqui): impressão
// automática + fila + retentativa + botão "Testar Impressão" já rodam em
// segundo plano pra lojas `direct_print` via `CaixaPrintStation.tsx` —
// mas sempre mandando pra "a impressora padrão do sistema operacional do
// aparelho do caixa" (`window.print()`), sem nenhuma tela de
// configuração e sem opção de impressora de REDE (IP).
//
// O QUE ESTA TELA ADICIONA: (1) cadastro de impressora — "impressora do
// sistema" (só documenta que window.print() já cobre isso, nenhuma config
// nova necessária), "rede" (IP+porta, ESC/POS puro, o caminho mais
// universal em impressora térmica) e "USB local" (nome do dispositivo já
// instalado no Windows/Linux do aparelho); (2) botão "Imprimir teste" por
// impressora cadastrada; (3) fila (`print_jobs`, migration 061) visível
// com status — histórico persistido no servidor, ao contrário do dedupe
// em localStorage do CaixaPrintStation, que só existe na memória de UM
// navegador.
//
// IMPORTANTE, documentado com transparência: impressoras 'network'/'usb'
// só imprimem de verdade com o agente local (`print-agent/`, fora do
// Next.js) rodando no computador da loja, consumindo esta mesma fila.
// Sem o agente rodando, o job fica 'pending' pra sempre — esta tela nunca
// finge que "enfileirou" é o mesmo que "imprimiu".

import { DOCS_IMPRESSAO, impressoraRecebe, impressorasDoDoc, rotuloDoc } from '@/lib/printDocs';
import { DOCS_DO_APARELHO, lerImpressaoDoAparelho, salvarImpressaoDoAparelho, type ImpressaoDoAparelho } from '@/lib/impressaoAparelho';
import React, { useEffect, useState, useCallback } from 'react';
import { Printer, Wifi, Usb, Monitor, Plus, Trash2, RotateCcw, Clock, CheckCircle2, XCircle, Loader2, AlertTriangle, X } from 'lucide-react';
import { Button, Input, Card, Badge } from '@/components/ui';
import { preContaAutomaticaLigada } from '@/lib/preConta';
import { ComputadorMesasCard } from '@/components/modules/ComputadorMesasCard';
import { AparelhosImprimemCard } from '@/components/modules/AparelhosImprimemCard';
import { TamanhoLetraCard } from '@/components/modules/TamanhoLetraCard';
import { toast } from '@/components/Toast';
import {
  fetchPrinterConfigs, createPrinterConfig, updatePrinterConfig, deletePrinterConfig,
  fetchPrintSectors, createPrintSector, deletePrintSector,
  enqueuePrintJob, fetchRecentPrintJobs, retryPrintJob, fetchDiscoveredPrinters, fetchPrintAgentStatus, updateStoreConfig,
  fetchImpressaoPausada, setImpressaoPausada, setPreContaAutomatica, fetchStoreById,
  fetchLocaisEstoque, salvarLocalEstoque, LocaisEstoqueStatus,
} from '@/lib/api';
import { printGenericTestTicket, buildGenericTestTicketText } from '@/lib/print';
import { PrinterConfig, PrintJob, PrintSector, Store } from '@/types';

const CONNECTION_LABELS: Record<PrinterConfig['connection_type'], string> = {
  browser_default: 'Impressora do sistema (padrão do computador)',
  network: 'Impressora de rede (IP)',
  usb: 'Impressora USB local',
};

const DESTINATION_LABELS: Record<PrinterConfig['destination'], string> = {
  kitchen: 'Cozinha',
  bar: 'Bar',
  all: 'Cozinha e Bar',
  // Achado ao vivo (2026-08-28, migration 064): loja real com 3
  // impressoras cabeadas distintas — a do caixa imprime o comprovante de
  // pagamento (printBillReceipt), não ticket de pedido.
  receipt: 'Caixa (comprovante)',
};

const STATUS_BADGE: Record<PrintJob['status'], { label: string; className: string; icon: React.ReactNode }> = {
  pending: { label: 'Na fila', className: 'bg-[var(--warn)]/10 text-[var(--warn)]', icon: <Clock size={12} className="mr-1" /> },
  printing: { label: 'Imprimindo...', className: 'bg-[var(--info)]/10 text-[var(--info)]', icon: <Loader2 size={12} className="mr-1 animate-spin" /> },
  done: { label: 'Impresso', className: 'bg-[var(--ok)]/10 text-[var(--ok)]', icon: <CheckCircle2 size={12} className="mr-1" /> },
  error: { label: 'Falhou', className: 'bg-[var(--err)]/10 text-[var(--err)]', icon: <XCircle size={12} className="mr-1" /> },
};

const CONNECTION_ICON: Record<PrinterConfig['connection_type'], React.ReactNode> = {
  browser_default: <Monitor size={16} />,
  network: <Wifi size={16} />,
  usb: <Usb size={16} />,
};

const normTokens = (s: string) => String(s || '').toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/[^A-Z0-9]+/).filter(Boolean);
// Mesma regra do app desktop (print-engine.js, resolverNomeLocal).
const resolverNomeLocal = (printer: PrinterConfig, host: string, locais: string[]): string | null => {
  const mapa = printer.machine_names || {};
  const k = Object.keys(mapa).find((x) => x.toLowerCase() === host.toLowerCase());
  if (k && mapa[k]) return mapa[k];
  if (printer.usb_system_name && locais.includes(printer.usb_system_name)) return printer.usb_system_name;
  const chaves = new Set([...normTokens(printer.name), ...normTokens(String(printer.usb_system_name || '').replace(/^IMP/i, ''))]);
  ['IMP', 'IMPRESSORA', 'PC', 'USB'].forEach((x) => chaves.delete(x));
  if (!chaves.size) return null;
  const achadas = locais.filter((n) => normTokens(n).some((t) => chaves.has(t)));
  return achadas.length === 1 ? achadas[0] : null;
};

const PrinterSettingsView: React.FC<{ store: Store; quemConfigura?: string }> = ({ store, quemConfigura }) => {
  const [printers, setPrinters] = useState<PrinterConfig[]>([]);
  const [salvandoDocs, setSalvandoDocs] = useState<string | null>(null);
  const [jobs, setJobs] = useState<PrintJob[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [showAddForm, setShowAddForm] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  // Largura de papel do teste — só afeta o ticket GENÉRICO desta tela
  // (buildGenericTestTicketText/printGenericTestTicket), nunca o
  // config.printer_paper_width_mm real da loja (usado nos tickets de
  // pedido de verdade). Pedido explícito do dono (2026-08-28): testar o
  // corte/quebra de linha em cada largura antes de decidir qual comprar.
  const [testPaperWidth, setTestPaperWidth] = useState<48 | 58 | 80>(48);

  // "Desativar impressões por agora" — ver setImpressaoPausada (lib/api.ts).
  const [pausada, setPausada] = useState(false);
  const [trocandoPausa, setTrocandoPausa] = useState(false);
  useEffect(() => { fetchImpressaoPausada(store.id).then(setPausada); }, [store.id]);
  // "Comanda automática" (a conta do cliente; chave de config `auto_pre_conta`, nome interno mantido): ligada por padrão; desligada, só o botão manual Imprimir da mesa imprime.
  const [preContaAuto, setPreContaAuto] = useState(true);
  const [trocandoPreConta, setTrocandoPreConta] = useState(false);
  useEffect(() => { fetchStoreById(store.id).then((s) => setPreContaAuto(preContaAutomaticaLigada(s?.config))).catch(() => {}); }, [store.id]);
  const alternarPreConta = async () => {
    setTrocandoPreConta(true);
    try {
      await setPreContaAutomatica(store.id, !preContaAuto);
      setPreContaAuto(!preContaAuto);
      toast.success(!preContaAuto ? 'Comanda automática ligada.' : 'Comanda automática desligada.');
    } catch {
      toast.error('Não foi possível mudar agora. Tente de novo.');
    } finally {
      setTrocandoPreConta(false);
    }
  };
  const alternarPausa = async () => {
    setTrocandoPausa(true);
    try {
      await setImpressaoPausada(store.id, !pausada);
      setPausada(!pausada);
      toast.success(!pausada ? 'Impressões desativadas. Nada vai sair nas impressoras.' : 'Impressões ligadas de novo.');
    } catch {
      toast.error('Não foi possível mudar agora. Tente de novo.');
    } finally {
      setTrocandoPausa(false);
    }
  };

  const [name, setName] = useState('');
  const [redeManual, setRedeManual] = useState(false);
  const [connectionType, setConnectionType] = useState<PrinterConfig['connection_type']>('network');
  const [ipAddress, setIpAddress] = useState('');
  const [port, setPort] = useState('9100');
  const [usbSystemName, setUsbSystemName] = useState('');
  const [destination, setDestination] = useState<PrinterConfig['destination']>('all');
  const [paperWidthMm, setPaperWidthMm] = useState<PrinterConfig['paper_width_mm']>(80);
  // Achado ao vivo (2026-08-28): lista de impressoras USB detectadas pelo
  // agente local (print-agent/, migration 065) — quando existe, vira
  // seletor em vez de campo de texto livre. Vazia = nenhum agente rodou
  // ainda nesta loja, cai pro texto livre (comportamento anterior).
  const [discoveredPrinters, setDiscoveredPrinters] = useState<{ name: string; machine: string; kind: string; label: string }[]>([]);
  const redePrinters = discoveredPrinters.filter((p) => p.kind === 'network');
  const sistemaPrinters = discoveredPrinters.filter((p) => p.kind !== 'network');
  const [usbManualEntry, setUsbManualEntry] = useState(false);
  // Achado ao vivo (2026-08-28/29, migration 066): não dava pra saber se o
  // agente local estava mesmo rodando -- `lastSeenAt` comparado contra
  // `Date.now()` do PRÓPRIO navegador (nunca contra o relógio do agente,
  // que pode estar errado). `null` = agente nunca rodou nesta loja.
  const [agentStatus, setAgentStatus] = useState<{ lastSeenAt: string; printersLoaded: number } | null>(null);

  const [setores, setSetores] = useState<PrintSector[]>([]);
  const [novoSetorNome, setNovoSetorNome] = useState('');
  // Local de estoque do Omie por local de preparo (30/09, migration 134). Só aparece
  // quando a loja tem a integração com o Estoque ligada.
  const [estoque, setEstoque] = useState<LocaisEstoqueStatus | null>(null);
  const [novoSetorLocal, setNovoSetorLocal] = useState('');
  const comOmie = !!estoque?.configurado && estoque.locais.length > 0;
  const [maquina, setMaquina] = useState<{ hostname: string; impressoras: string[] } | null>(null);
  // Onde cada papel sai a partir DESTE computador (guardado no aparelho). Ver lib/impressaoAparelho.ts.
  const [escolhaAparelho, setEscolhaAparelho] = useState<ImpressaoDoAparelho>({});
  useEffect(() => { setEscolhaAparelho(lerImpressaoDoAparelho(store.id)); }, [store.id]);
  useEffect(() => {
    window.electronApp?.localPrinters?.().then(setMaquina).catch(() => {});
  }, []);

  const load = useCallback(async () => {
    fetchPrintSectors(store.id).then(setSetores).catch(() => {});
    const [printerList, jobList, discovered, agent] = await Promise.all([
      fetchPrinterConfigs(store.id),
      fetchRecentPrintJobs(store.id, 30),
      fetchDiscoveredPrinters(store.id),
      fetchPrintAgentStatus(store.id),
    ]);
    setPrinters(printerList);
    setJobs(jobList);
    setDiscoveredPrinters(discovered);
    setAgentStatus(agent);
    setIsLoading(false);
  }, [store.id]);

  useEffect(() => {
    load();
    // Backstop de 5s pra ver o status da fila avançar (pending -> done/error)
    // sem precisar recarregar a página manualmente — mesmo padrão de
    // polling já usado no CaixaPrintStation, só que mais simples (não
    // precisa de Realtime aqui, é uma tela de configuração, não operação).
    const intervalId = window.setInterval(load, 5000);
    return () => window.clearInterval(intervalId);
  }, [load]);

  const resetForm = () => {
    setName('');
    setConnectionType('network');
    setIpAddress('');
    setPort('9100');
    setUsbSystemName('');
    setDestination('all');
    setPaperWidthMm(80);
    setShowAddForm(false);
  };

  // O sistema decide o tamanho da impressão (pedido do dono, 2026-09-18): a largura
  // escolhida aqui vira também a largura padrão de comanda/comprovante da loja
  // (stores.config.printer_paper_width_mm, lida em todos os pontos de impressão).
  // A4 (210) só vale pro cupom fiscal, não mexe na térmica.
  const syncStorePaperWidth = async (mm: PrinterConfig['paper_width_mm']) => {
    if (mm !== 58 && mm !== 80) return;
    const config = { ...(store.config || {}), printer_paper_width_mm: mm };
    try {
      await updateStoreConfig(store.id, config);
      Object.assign(store, { config });
    } catch (e) {
      console.error('Falha ao sincronizar a largura do papel da loja:', e);
    }
  };

  const handleAddPrinter = async () => {
    if (!name.trim()) { toast.error('Dê um nome pra essa impressora (ex: "Cozinha").'); return; }
    if (connectionType === 'network' && !ipAddress.trim()) { toast.error('Informe o IP da impressora de rede.'); return; }
    if (connectionType === 'usb' && !usbSystemName.trim()) { toast.error('Informe o nome da impressora instalada no sistema.'); return; }
    setIsSaving(true);
    try {
      const result = await createPrinterConfig({
        storeId: store.id,
        name: name.trim(),
        connectionType,
        ipAddress: connectionType === 'network' ? ipAddress.trim() : null,
        port: connectionType === 'network' ? (parseInt(port, 10) || 9100) : undefined,
        usbSystemName: connectionType === 'usb' ? usbSystemName.trim() : null,
        destination,
        paperWidthMm,
      });
      if (!result.success) { toast.error(result.message || 'Erro ao salvar impressora.'); return; }
      await syncStorePaperWidth(paperWidthMm);
      toast.success('Impressora cadastrada.');
      resetForm();
      load();
    } finally {
      setIsSaving(false);
    }
  };

  const handleToggleActive = async (printer: PrinterConfig) => {
    const result = await updatePrinterConfig(printer.id, { is_active: !printer.is_active });
    if (!result.success) { toast.error(result.message || 'Erro ao atualizar.'); return; }
    load();
  };

  const handleChangePaperWidth = async (printer: PrinterConfig, mm: PrinterConfig['paper_width_mm']) => {
    const result = await updatePrinterConfig(printer.id, { paper_width_mm: mm });
    if (!result.success) { toast.error(result.message || 'Erro ao atualizar o tamanho do papel.'); return; }
    await syncStorePaperWidth(mm);
    toast.success(`Papel de "${printer.name}" agora é ${mm === 210 ? 'A4' : mm + 'mm'}.`);
    load();
  };

  const handleDelete = async (printer: PrinterConfig) => {
    if (!confirm(`Remover a impressora "${printer.name}"? A fila de jobs antigos dela continua no histórico.`)) return;
    const result = await deletePrinterConfig(printer.id);
    if (!result.success) { toast.error(result.message || 'Erro ao remover.'); return; }
    toast.success('Impressora removida.');
    load();
  };

  // Impressão de teste: pra 'browser_default' usa o MESMO caminho já
  // testado do CaixaPrintStation (window.print(), sem passar pela fila —
  // não tem agente nenhum pra consumir um job aqui, o navegador imprime
  // na hora). Pra 'network'/'usb', enfileira um print_job de verdade —
  // só imprime se o agente local estiver rodando e pegando a fila desta
  // loja, o que esta tela deixa claro no aviso abaixo do botão.
  // Ticket 100% genérico (buildGenericTestTicketText/printGenericTestTicket,
  // lib/print.ts) — sem dado de pedido/mesa/cliente real, só pra validar
  // que a impressora física recebe e corta o texto certo na largura
  // escolhida (testPaperWidth). Nunca usa printKitchenTicket/
  // buildKitchenTicketText (esses são o caminho de PEDIDO DE VERDADE).
  const handleTestPrint = async (printer: PrinterConfig) => {
    setTestingId(printer.id);
    try {
      if (printer.connection_type === 'browser_default') {
        const ok = await printGenericTestTicket(testPaperWidth, store.name);
        if (ok) toast.success('Ticket de teste enviado ao navegador. Confira a impressora.');
        else toast.error('Falha ao enviar o ticket de teste.');
        return;
      }
      const content = buildGenericTestTicketText(testPaperWidth, store.name);
      const result = await enqueuePrintJob({
        storeId: store.id,
        printerConfigId: printer.id,
        destination: printer.destination,
        title: `Teste (${testPaperWidth}mm) — ${printer.name}`,
        content,
      });
      if (result.success) toast.success('Teste enfileirado. Com o app aberto no computador da impressora, sai em segundos.');
      else toast.error(result.message || 'Erro ao enfileirar o teste.');
      load();
    } finally {
      setTestingId(null);
    }
  };

  const handleRetryJob = async (job: PrintJob) => {
    if (pausada) { toast.error('As impressões estão desativadas nesta loja.'); return; }
    const result = await retryPrintJob(job.id);
    if (!result.success) { toast.error(result.message || 'Erro ao reenviar.'); return; }
    toast.success('Reenviado pra fila.');
    load();
  };

  // Resumo dos dois papéis (só leitura): qual impressora imprime os PEDIDOS de cada local e qual imprime a COMANDA.
  const pedidosPorLocal = (() => {
    const mapa = new Map<string, string[]>();
    impressorasDoDoc(printers, 'comanda').forEach((p) => {
      const local = setores.find((x) => x.id === p.sector_id)?.name ?? DESTINATION_LABELS[p.destination];
      mapa.set(local, [...(mapa.get(local) ?? []), p.name]);
    });
    return Array.from(mapa, ([local, impressoras]) => ({ local, impressoras }));
  })();
  const comandaAuto = impressorasDoDoc(printers, 'pre_conta', { soConfigurado: true });
  const comandaManual = impressorasDoDoc(printers, 'pre_conta');

  if (isLoading) {
    return <div className="text-center py-10 text-[var(--text-muted)] text-sm">Carregando...</div>;
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-[17px] font-semibold tracking-[-0.01em] text-[var(--text)] flex items-center gap-2"><Printer size={18} className="text-[var(--text-muted)]" /> Impressoras</h3>
          <p className="text-[13px] text-[var(--text-muted)] mt-0.5">
            Cadastre as impressoras da loja e teste cada uma antes de abrir pro cliente.
          </p>
        </div>
        {!showAddForm && (
          <Button size="sm" variant="secondary" onClick={() => setShowAddForm(true)}>
            <Plus size={14} /> Nova impressora
          </Button>
        )}
      </div>

      <Card className={`p-4 flex items-center justify-between gap-4 flex-wrap ${pausada ? 'bg-[var(--warn)]/10' : ''}`}>
        <div className="min-w-0 flex-1">
          <p className="text-[15px] font-semibold text-[var(--text)] flex items-center gap-2">
            <span className={`w-2 h-2 rounded-full shrink-0 ${pausada ? 'bg-[var(--warn)]' : 'bg-[var(--ok)]'}`} />
            {pausada ? 'Impressões desativadas' : 'Impressões ligadas'}
          </p>
          <p className="text-[13px] text-[var(--text-muted)] mt-0.5">
            {pausada
              ? 'Nada sai nas impressoras da loja: cozinha, bar, cupom, comprovante e testes. O que for lançado agora não imprime depois.'
              : 'Pra testar sem sair papel na loja, desative por agora e ligue de novo quando quiser.'}
          </p>
        </div>
        <Button size="sm" variant={pausada ? 'primary' : 'secondary'} onClick={alternarPausa} disabled={trocandoPausa}>
          {trocandoPausa ? <Loader2 size={14} className="animate-spin" /> : null}
          {pausada ? 'Ligar impressões' : 'Desativar impressões por agora'}
        </Button>
      </Card>

      {/* Dois papéis, separados: PEDIDO (local de preparo) e COMANDA (conta do cliente, antes da nota fiscal). */}
      <Card className="p-4 space-y-2">
        <p className="text-[15px] font-semibold text-[var(--text)]">Pedidos (por local de preparo)</p>
        <p className="text-[13px] text-[var(--text-muted)]">
          O pedido é o papel que sai no local onde o item é preparado (Cozinha, Bar, Pizzaria...). Cada local imprime na sua impressora: na impressora, marque &quot;Pedidos&quot; e escolha o local dela.
        </p>
        {pedidosPorLocal.length === 0 ? (
          <p className="text-[13px] text-[var(--warn)]">Nenhuma impressora marcada para Pedidos: o pedido sai na janela de impressão do aparelho.</p>
        ) : (
          <ul className="text-[13px] text-[var(--text)] space-y-0.5">
            {pedidosPorLocal.map((l) => (
              <li key={l.local}><span className="font-medium">{l.local}</span> <span className="text-[var(--text-muted)]">→ {l.impressoras.join(', ')}</span></li>
            ))}
          </ul>
        )}
      </Card>

      <Card className="p-4 space-y-3">
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <div className="min-w-0 flex-1">
            <p className="text-[15px] font-semibold text-[var(--text)] flex items-center gap-2">
              <span className={`w-2 h-2 rounded-full shrink-0 ${preContaAuto ? 'bg-[var(--ok)]' : 'bg-[var(--text-muted)]'}`} />
              {preContaAuto ? 'Comanda automática ligada' : 'Comanda automática desligada'}
            </p>
            <p className="text-[13px] text-[var(--text-muted)] mt-0.5">
              {preContaAuto
                ? 'Comanda (conta do cliente): quando uma mesa pede a conta, a comanda com preços sai sozinha nas impressoras marcadas com "Comanda (conta do cliente)". Mesa que já estava aberta não reimprime sozinha.'
                : 'Comanda (conta do cliente): ela não sai sozinha. Só o botão Imprimir da mesa imprime. Os pedidos da cozinha e do bar não mudam.'}
            </p>
          </div>
          <Button size="sm" variant={preContaAuto ? 'secondary' : 'primary'} onClick={alternarPreConta} disabled={trocandoPreConta}>
            {trocandoPreConta ? <Loader2 size={14} className="animate-spin" /> : null}
            {preContaAuto ? 'Desligar comanda automática' : 'Ligar comanda automática'}
          </Button>
        </div>
        <p className="text-[13px] text-[var(--text-muted)]">
          A comanda é a conta com preços entregue ao cliente antes da nota fiscal.{' '}
          {comandaAuto.length > 0
            ? <>Impressora da comanda automática: <span className="font-medium text-[var(--text)]">{comandaAuto.map((p) => p.name).join(', ')}</span>.</>
            : comandaManual.length > 0
              ? <>Nenhuma impressora marcada para a automática. O botão Imprimir sai em: <span className="font-medium text-[var(--text)]">{comandaManual.map((p) => p.name).join(', ')}</span>.</>
              : <>Nenhuma impressora marcada: a comanda sai na janela de impressão do aparelho (só manual).</>}
        </p>
      </Card>

      <ComputadorMesasCard store={store} quemConfigura={quemConfigura} />

      <AparelhosImprimemCard store={store} />
      <TamanhoLetraCard store={store} />

      <Card className="p-4 space-y-3">
        <div>
          <p className="text-[15px] font-semibold text-[var(--text)]">Este computador{maquina?.hostname ? ` (${maquina.hostname})` : ''}</p>
          <p className="text-[13px] text-[var(--text-muted)] mt-0.5">
            Escolha onde sai cada papel impresso por este computador. Vale só aqui: cada computador e celular tem a sua escolha. Os pedidos continuam saindo no local de preparo.
          </p>
        </div>
        {(() => {
          const opcoes = printers.filter((p) => p.is_active && (p.connection_type === 'network' || p.connection_type === 'usb'));
          return (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {DOCS_DO_APARELHO.map((doc) => {
                const ids = escolhaAparelho[doc];
                const valor = ids === undefined ? 'loja' : ids.length === 0 ? 'nenhuma' : ids[0];
                const daLoja = impressorasDoDoc(printers, doc).filter((p) => p.connection_type === 'network' || p.connection_type === 'usb').map((p) => p.name);
                return (
                  <div key={doc} className="flex flex-col gap-1">
                    <label htmlFor={`aparelho-${doc}`} className="text-[13px] font-medium text-[var(--text-muted)]">{rotuloDoc(doc)}</label>
                    <select
                      id={`aparelho-${doc}`}
                      value={valor}
                      onChange={(e) => {
                        const v = e.target.value;
                        setEscolhaAparelho(salvarImpressaoDoAparelho(store.id, doc, v === 'loja' ? null : v === 'nenhuma' ? [] : [v]));
                        toast.success(v === 'loja' ? `${rotuloDoc(doc)}: igual à loja neste computador.` : v === 'nenhuma' ? `${rotuloDoc(doc)}: não imprime neste computador.` : `${rotuloDoc(doc)}: sai em ${opcoes.find((p) => p.id === v)?.name ?? 'impressora'} quando impresso daqui.`);
                      }}
                      className="w-full rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text)] max-sm:text-base"
                    >
                      <option value="loja">Igual à loja{daLoja.length ? ` (${daLoja.join(', ')})` : ''}</option>
                      {opcoes.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                      <option value="nenhuma">Não imprimir neste computador</option>
                      {valor !== 'loja' && valor !== 'nenhuma' && !opcoes.some((p) => p.id === valor) && <option value={valor}>Impressora apagada ou desativada (segue a loja)</option>}
                    </select>
                  </div>
                );
              })}
            </div>
          );
        })()}
        <p className="text-[12px] text-[var(--text-muted)]">
          A comanda automática (quando a mesa pede a conta) sai uma vez só, na impressora escolhida pelo primeiro aparelho que mandar imprimir.
        </p>
      </Card>

      {printers.some((p) => p.connection_type === 'network' || p.connection_type === 'usb') && (() => {
        // 90s de folga sobre o heartbeat de 30s do agente (migration 066) --
        // cobre um ciclo perdido por lentidão de rede sem gritar "offline"
        // à toa. Compara contra Date.now() do NAVEGADOR, nunca contra o
        // relógio do computador do agente (pode estar errado/atrasado).
        const ageMs = agentStatus ? Date.now() - new Date(agentStatus.lastSeenAt).getTime() : null;
        const online = ageMs !== null && ageMs < 90000;
        return (
          <Card className={`p-3 px-4 flex items-center gap-2.5 text-[13px] font-medium ${online ? 'text-[var(--ok)]' : 'text-[var(--err)]'}`}>
            {online ? <CheckCircle2 size={16} /> : <AlertTriangle size={16} />}
            {/* Desde 2026-09-12 quem manda esse heartbeat normalmente é o
                próprio app desktop (desktop/electron/print-engine.js), não
                mais um programa à parte — por isso a mensagem fala em
                "impressão ligada", e o texto de quando NÃO está ligada diz
                o que resolve na prática (abrir o app no PC da loja) em vez
                de mandar procurar um agente pra instalar. */}
            {online
              ? `Impressão ligada — ${agentStatus!.printersLoaded} impressora(s) carregada(s).`
              : agentStatus
                ? `Impressão offline há ${Math.round((ageMs as number) / 60000)} min — impressoras USB/rede não vão imprimir sozinhas até o app da loja voltar a abrir.`
                : 'Impressão nunca ligou nesta loja — abra o app Norte Vendas no computador onde a impressora está conectada e faça login nesta loja.'}
          </Card>
        );
      })()}

      <Card className="p-3 flex items-center justify-between gap-3 flex-wrap bg-[var(--surface-2)]">
        <div>
          <p className="text-xs font-semibold text-[var(--text)]">Largura do papel do teste</p>
          <p className="text-[11px] text-[var(--text-muted)]">Só afeta o ticket genérico de "Imprimir teste" abaixo — não muda a configuração real da loja.</p>
        </div>
        <div className="flex gap-1.5">
          {([48, 58, 80] as const).map((mm) => (
            <button
              key={mm}
              type="button"
              onClick={() => setTestPaperWidth(mm)}
              className={`h-8 max-sm:h-11 px-3.5 rounded-full text-[13px] font-semibold num u-motion u-press-sm ${
                testPaperWidth === mm ? 'bg-[var(--brand-fill)] text-white' : 'bg-[var(--surface-2)] text-[var(--text)] hover:bg-[var(--border)]'
              }`}
            >
              {mm}mm
            </button>
          ))}
        </div>
      </Card>

      {showAddForm && (
        <Card className="p-4 space-y-3">
          <Input label="Nome" placeholder="Ex: Cozinha, Bar, Balcão" value={name} onChange={(e) => setName(e.target.value)} />

          <div className="flex flex-col gap-1">
            <label className="text-[13px] font-medium text-[var(--text-muted)]">Tamanho do papel desta impressora</label>
            <div className="flex gap-2">
              {([58, 80, 210] as const).map((mm) => (
                <button
                  key={mm}
                  type="button"
                  onClick={() => setPaperWidthMm(mm)}
                  className={`px-4 py-2 rounded-[var(--r-md)] border text-sm font-semibold u-motion u-press-sm ${
                    paperWidthMm === mm ? 'border-[var(--brand)] bg-[var(--brand)]/10 text-[var(--brand)]' : 'border-[var(--border)] text-[var(--text-muted)]'
                  }`}
                >
                  {mm === 210 ? 'A4' : `${mm}mm`}
                </button>
              ))}
            </div>
            <p className="text-[11px] text-[var(--text-muted)]">É o sistema que define o tamanho da impressão (pedido, comanda, comprovante e cupom fiscal) — não depende de configurar o driver.</p>
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-[13px] font-medium text-[var(--text-muted)]">Tipo de conexão</label>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {(['browser_default', 'network', 'usb'] as const).map((type) => (
                <button
                  key={type}
                  type="button"
                  onClick={() => setConnectionType(type)}
                  className={`flex items-center gap-2 p-3 rounded-[var(--r-md)] border text-left text-sm u-motion u-press-sm ${
                    connectionType === type ? 'border-[var(--brand)] bg-[var(--brand)]/5 text-[var(--brand)]' : 'border-[var(--border)] text-[var(--text-muted)]'
                  }`}
                >
                  {CONNECTION_ICON[type]}
                  <span className="text-xs font-medium">{CONNECTION_LABELS[type]}</span>
                </button>
              ))}
            </div>
          </div>

          {connectionType === 'browser_default' && (
            <p className="text-xs text-[var(--text-muted)] bg-[var(--surface-2)] rounded-[var(--r-md)] p-3">
              Não precisa de mais nada — configure essa impressora como padrão no Windows/Mac do computador do caixa. O sistema já imprime automaticamente nela (mesmo mecanismo de sempre).
            </p>
          )}

          {connectionType === 'network' && (
            <div className="flex flex-col gap-3">
            {redePrinters.length > 0 && (
              <div className="flex flex-col gap-1">
                <label className="text-[13px] font-medium text-[var(--text-muted)]">Impressoras achadas na rede da loja (porta 9100)</label>
                <select
                  value={ipAddress ? `${ipAddress}:${port}` : ''}
                  onChange={(e) => { const [ip, pt] = e.target.value.split(':'); if (ip) { setIpAddress(ip); setPort(pt || '9100'); const ach = redePrinters.find((r) => r.name === e.target.value); if (!name.trim()) setName(ach?.label || `Impressora ${ip}`); } }}
                  className="w-full rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text)] max-sm:text-base"
                >
                  <option value="">Selecione (ou digite o IP abaixo)...</option>
                  {redePrinters.map((p) => (
                    <option key={`${p.machine}|${p.name}`} value={p.name}>{p.label ? `${p.label} — ${p.name}` : p.name}</option>
                  ))}
                </select>
                <p className="text-xs text-[var(--text-muted)]">A lista se atualiza a cada 5 minutos pelo app desktop aberto na loja. Se tiver mais de uma, imprima "Imprimir teste" para descobrir qual é qual.</p>
              </div>
            )}
            {redePrinters.length > 0 && !redeManual && (
              <button type="button" onClick={() => setRedeManual(true)} className="text-xs text-[var(--brand)] self-start underline">
                Não achei a minha, digitar o IP manualmente
              </button>
            )}
            {(redePrinters.length === 0 || redeManual) && (
            <div className="grid grid-cols-1 sm:grid-cols-[1fr_120px] gap-3">
              <Input label="IP da impressora" placeholder="Ex: 192.168.0.50" value={ipAddress} onChange={(e) => setIpAddress(e.target.value)} />
              <Input label="Porta" placeholder="9100" value={port} onChange={(e) => setPort(e.target.value)} />
            </div>
            )}
            </div>
          )}

          {connectionType === 'usb' && (
            sistemaPrinters.length > 0 && !usbManualEntry ? (
              <div className="flex flex-col gap-1">
                <label className="text-[13px] font-medium text-[var(--text-muted)]">Impressora instalada no computador do caixa/cozinha (escolha a do PC onde ela está ligada)</label>
                <select
                  value={usbSystemName}
                  onChange={(e) => setUsbSystemName(e.target.value)}
                  className="w-full rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text)] max-sm:text-base"
                >
                  <option value="">Selecione...</option>
                  {sistemaPrinters
                    .filter((p) => !/^(fax|microsoft (print to pdf|xps document writer)|onenote)/i.test(p.name))
                    .map((p) => (
                      <option key={`${p.machine}|${p.name}`} value={p.name}>{p.machine ? `${p.name} — ${p.machine}` : p.name}</option>
                    ))}
                </select>
                <button type="button" onClick={() => setUsbManualEntry(true)} className="text-xs text-[var(--brand)] self-start mt-1 underline">
                  Não achei a minha, digitar o nome manualmente
                </button>
              </div>
            ) : (
              <div className="flex flex-col gap-1">
                <Input label="Nome da impressora no sistema" placeholder="Ex: EPSON TM-T20" value={usbSystemName} onChange={(e) => setUsbSystemName(e.target.value)} />
                {sistemaPrinters.length > 0 && (
                  <button type="button" onClick={() => setUsbManualEntry(false)} className="text-xs text-[var(--brand)] self-start underline">
                    Ver impressoras detectadas automaticamente
                  </button>
                )}
              </div>
            )
          )}

          {(connectionType === 'network' || connectionType === 'usb') && (
            <p className="text-xs text-[var(--warn)] bg-[var(--warn)]/10 rounded-[var(--r-md)] p-3">
              Impressora de rede/USB só sai no papel com o app Norte Vendas aberto e logado nesta loja, no computador onde a impressora está ligada — ele imprime sozinho, sem instalar mais nada. Com o app fechado (ou usando só o navegador), os jobs ficam "na fila".
            </p>
          )}

          <div className="flex flex-col gap-1">
            <label className="text-[13px] font-medium text-[var(--text-muted)]">Destino</label>
            <div className="flex gap-2">
              {(['kitchen', 'bar', 'all', 'receipt'] as const).map((dest) => (
                <button
                  key={dest}
                  type="button"
                  onClick={() => setDestination(dest)}
                  className={`h-8 max-sm:h-11 px-3.5 rounded-full text-[13px] font-medium u-motion u-press-sm ${
                    destination === dest ? 'bg-[var(--brand-fill)] text-white' : 'bg-[var(--surface-2)] text-[var(--text)] hover:bg-[var(--border)]'
                  }`}
                >
                  {DESTINATION_LABELS[dest]}
                </button>
              ))}
            </div>
          </div>

          <div className="flex gap-2 pt-1">
            <Button size="sm" onClick={handleAddPrinter} isLoading={isSaving}>Salvar impressora</Button>
            <Button size="sm" variant="ghost" onClick={resetForm}>Cancelar</Button>
          </div>
        </Card>
      )}

      <p className="text-xs text-[var(--text-muted)]">
        Locais de preparo (Cozinha, Bar, Pizzaria...) e a baixa de estoque de cada um agora ficam em Administração → Locais de preparo. Aqui você escolhe o que cada impressora imprime.
      </p>

      {printers.length === 0 && !showAddForm ? (
        <p className="text-sm text-[var(--text-muted)] text-center py-6">Nenhuma impressora cadastrada ainda.</p>
      ) : (
        <div className="space-y-2">
          {printers.map((printer) => (
            <Card key={printer.id} className={`p-4 flex flex-wrap items-center justify-between gap-3 max-sm:flex-col max-sm:flex-nowrap max-sm:items-stretch ${!printer.is_active ? 'opacity-50' : ''}`}>
              <div className="flex items-center gap-3 min-w-[220px] flex-1">
                <div className="text-[var(--text-muted)]">{CONNECTION_ICON[printer.connection_type]}</div>
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-[var(--text)] truncate">{printer.name}</p>
                  <p className="text-xs text-[var(--text-muted)] truncate">
                    {CONNECTION_LABELS[printer.connection_type]}
                    {printer.connection_type === 'network' && ` — ${printer.ip_address}:${printer.port}`}
                    {printer.connection_type === 'usb' && ` — ${printer.usb_system_name}`}
                    {' · '}{DESTINATION_LABELS[printer.destination]}
                  </p>
                  {printer.connection_type === 'usb' && maquina?.hostname && (() => {
                    // Lista deste computador: a detecção local; se ela falhar (PowerShell lento
                    // no Windows 11), usa o que o app deste PC já publicou.
                    const impressorasDaqui = maquina.impressoras.length > 0
                      ? maquina.impressoras
                      : discoveredPrinters.filter((d) => d.kind !== 'network' && d.machine.toLowerCase() === maquina.hostname.toLowerCase()).map((d) => d.name);
                    const auto = resolverNomeLocal({ ...printer, machine_names: {} }, maquina.hostname, impressorasDaqui);
                    const manual = Object.entries(printer.machine_names || {}).find(([h]) => h.toLowerCase() === maquina.hostname.toLowerCase())?.[1] || '';
                    const efetivo = manual || auto;
                    return (
                      <div className="mt-1 flex items-center gap-2 flex-wrap">
                        <span className={`text-xs ${efetivo ? 'text-[var(--ok)]' : 'text-[var(--warn)]'}`}>
                          Neste computador ({maquina.hostname}):
                        </span>
                        <select
                          value={manual}
                          onChange={async (e) => {
                            const mapa = { ...(printer.machine_names || {}) };
                            Object.keys(mapa).forEach((h) => { if (h.toLowerCase() === maquina.hostname.toLowerCase()) delete mapa[h]; });
                            if (e.target.value) mapa[maquina.hostname] = e.target.value;
                            const r = await updatePrinterConfig(printer.id, { machine_names: mapa });
                            if (!r.success) { toast.error(r.message || 'Erro ao salvar.'); return; }
                            toast.success('Impressora deste computador salva.');
                            load();
                          }}
                          className="rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-xs text-[var(--text)] max-sm:text-base"
                        >
                          <option value="">{auto ? `Automático: ${auto}` : 'Não encontrada — escolha'}</option>
                          {impressorasDaqui.map((n) => <option key={n} value={n}>{n}</option>)}
                        </select>
                      </div>
                    );
                  })()}
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-end gap-2 max-sm:justify-start">
                {(printer.connection_type === 'usb' || printer.connection_type === 'network') && (
                  <select
                    value={printer.print_mode ?? 'driver'}
                    onChange={async (e) => {
                      const r = await updatePrinterConfig(printer.id, { print_mode: e.target.value as 'driver' | 'raw' });
                      if (!r.success) { toast.error(r.message || 'Erro ao mudar o modo de impressão.'); return; }
                      toast.success(`"${printer.name}" agora imprime no modo ${e.target.value === 'raw' ? 'direto (ESC/POS)' : 'padrão (driver)'}.`);
                      load();
                    }}
                    className="rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-xs font-semibold text-[var(--text)] max-sm:text-base"
                    title="Modo de impressão: Padrão usa o driver do Windows; Direto manda ESC/POS para a térmica (use se a fonte sair errada)"
                  >
                    <option value="driver">Padrão</option>
                    <option value="raw">Direto</option>
                  </select>
                )}
                {(printer.connection_type === 'usb' || printer.connection_type === 'network') && (
                  <label className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text)] cursor-pointer select-none" title="Adiciona linhas em branco no fim de cada impressão pra dar pra cortar o papel certo">
                    <input
                      type="checkbox"
                      checked={Boolean(printer.bottom_margin)}
                      onChange={async (e) => {
                        const r = await updatePrinterConfig(printer.id, { bottom_margin: e.target.checked });
                        if (!r.success) { toast.error(r.message || 'Erro ao salvar.'); return; }
                        toast.success(e.target.checked ? `"${printer.name}" agora imprime com margem embaixo.` : `"${printer.name}" sem margem embaixo.`);
                        load();
                      }}
                      className="size-4 accent-[var(--brand)]"
                    />
                    Margem embaixo
                  </label>
                )}
                {(printer.connection_type === 'usb' || printer.connection_type === 'network') && (
                  <div className="order-last basis-full flex flex-wrap items-center gap-x-4 gap-y-2 rounded-[var(--r-md)] bg-[var(--surface-2)] px-3 py-2" title="Marque o que esta impressora deve imprimir. Cada documento sai só nas impressoras marcadas.">
                    <span className="text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">Imprime:</span>
                    {DOCS_IMPRESSAO.map((d) => (
                      <label key={d.id} className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text)] cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={impressoraRecebe(printer, d.id)}
                          disabled={salvandoDocs === printer.id}
                          onChange={async (e) => {
                            // Trava a linha até salvar e recarregar: dois cliques rápidos não se sobrescrevem mais.
                            setSalvandoDocs(printer.id);
                            const atuais = DOCS_IMPRESSAO.map((x) => x.id).filter((id) => impressoraRecebe(printer, id));
                            const novos = e.target.checked ? [...atuais, d.id] : atuais.filter((id) => id !== d.id);
                            if (novos.length === 0) { setSalvandoDocs(null); toast.error('Marque ao menos um documento (ou desative a impressora).'); return; }
                            const r = await updatePrinterConfig(printer.id, { documentos: novos });
                            if (!r.success) { setSalvandoDocs(null); toast.error(r.message || 'Erro ao salvar.'); return; }
                            toast.success(`"${printer.name}": ${e.target.checked ? 'passa a imprimir' : 'deixa de imprimir'} ${d.rotulo.toLowerCase()}.`);
                            await load();
                            setSalvandoDocs(null);
                          }}
                          className="size-4 accent-[var(--brand)]"
                        />
                        {d.rotulo}
                      </label>
                    ))}
                  </div>
                )}
                {printer.destination !== 'receipt' && (
                  <select
                    value={printer.sector_id || (printer.destination === 'bar' ? 'bar' : printer.destination === 'all' ? 'all' : 'kitchen')}
                    onChange={async (e) => {
                      const v = e.target.value;
                      const st = setores.find((x) => x.id === v);
                      const updates = st
                        ? { sector_id: st.id, destination: st.base }
                        : { sector_id: null, destination: v as 'kitchen' | 'bar' | 'all' };
                      const r = await updatePrinterConfig(printer.id, updates);
                      if (!r.success) { toast.error(r.message || 'Erro ao salvar.'); return; }
                      toast.success(`"${printer.name}" agora imprime: ${st ? st.name : v === 'bar' ? 'Bar' : v === 'all' ? 'Cozinha e Bar' : 'Cozinha'}.`);
                      load();
                    }}
                    className="rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-xs font-semibold text-[var(--text)] max-sm:text-base"
                    title="O que esta impressora imprime"
                  >
                    <option value="kitchen">Imprime: Cozinha</option>
                    <option value="bar">Imprime: Bar</option>
                    {printer.destination === 'all' && <option value="all">Imprime: Cozinha e Bar</option>}
                    {setores.map((st) => <option key={st.id} value={st.id}>Imprime: {st.name}</option>)}
                  </select>
                )}
                <select
                  value={printer.paper_width_mm ?? 80}
                  onChange={(e) => handleChangePaperWidth(printer, Number(e.target.value) as PrinterConfig['paper_width_mm'])}
                  className="rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-xs font-semibold text-[var(--text)] max-sm:text-base"
                  title="Tamanho do papel"
                >
                  <option value={58}>58mm</option>
                  <option value={80}>80mm</option>
                  <option value={210}>A4</option>
                </select>
                <Button size="sm" variant="secondary" onClick={() => handleTestPrint(printer)} isLoading={testingId === printer.id}>
                  Imprimir teste
                </Button>
                <Button size="sm" variant="ghost" onClick={() => handleToggleActive(printer)} title={printer.is_active ? 'Desativar' : 'Ativar'}>
                  {printer.is_active ? 'Ativa' : 'Inativa'}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => handleDelete(printer)}>
                  <Trash2 size={14} className="text-[var(--err)]" />
                </Button>
              </div>
            </Card>
          ))}
        </div>
      )}

      <div>
        <h3 className="text-[17px] font-semibold tracking-[-0.01em] text-[var(--text)] mb-1">Fila de impressão (últimos 30)</h3>
        <p className="text-xs text-[var(--text-muted)] mb-3">
          Jobs enviados pra impressoras de rede/USB. Atualiza sozinho a cada 5s.
        </p>
        {jobs.length === 0 ? (
          <p className="text-sm text-[var(--text-muted)] text-center py-6">Nenhum job na fila ainda.</p>
        ) : (
          <div className="space-y-1.5">
            {jobs.map((job) => {
              const statusInfo = STATUS_BADGE[job.status];
              return (
                <div key={job.id} className="flex items-center justify-between gap-3 bg-[var(--surface-2)] rounded-[var(--r-md)] px-3 py-2">
                  <div className="min-w-0">
                    <p className="text-sm text-[var(--text)] truncate">{job.title}</p>
                    <p className="text-[11px] text-[var(--text-muted)]">
                      {new Date(job.created_at).toLocaleTimeString('pt-BR')}
                      {job.status === 'error' && job.error_message ? ` — ${job.error_message}` : ''}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <Badge color={statusInfo.className}>{statusInfo.icon}{statusInfo.label}</Badge>
                    {job.status === 'error' && (
                      <Button size="sm" variant="ghost" onClick={() => handleRetryJob(job)}>
                        <RotateCcw size={14} />
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};

export default PrinterSettingsView;
