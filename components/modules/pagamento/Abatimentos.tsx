'use client';
// Abatimentos na tela de pagamento (ticket 02 do desconto-gerente, 15/12/2026): Desconto, Voucher e Cortesia no mesmo lugar,
// com a liberação do gerente para Desconto e Cortesia. Usado pela mesa (TablesView) e pelo balcão (CounterView), que dividem
// o PaymentCaptureFields. A conta (o que vale, o que cai) vive em lib/descontoConta.ts; aqui só a tela e o estado.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Modal, Input, Button, SegmentedControl } from '@/components/ui';
import { toast } from '@/components/Toast';
import { autorizarGerente } from '@/lib/api';
import { formatBRL, centavos } from '@/lib/calc';
import { ehGerente, formaPedeLiberacao } from '@/lib/liberacaoGerente';
import {
  calcularDesconto, faltaPagar, limiteDoDesconto, lerValorDigitado, montarDescontoGravado, rotuloDoDesconto, validarDescontoDigitado,
  MOTIVOS_DESCONTO, MOTIVO_TEXTO_MAX, type DescontoGravado, type LiberacaoGerente, type MotivoDesconto, type TipoDesconto,
} from '@/lib/descontoConta';
import { lembrarSocio, nomeCanonico, sugerirSocios } from '@/lib/sociosSugestoes';
import type { StoreUser } from '@/types';

// Esc dentro da janela fecha SÓ ela (as janelas de baixo, como "Receber pagamento", também ouvem Esc no document).
function useEscSoDaJanela(aberto: boolean, fechar: () => void) {
  const ref = useRef(fechar);
  useEffect(() => { ref.current = fechar; });
  useEffect(() => {
    if (!aberto) return;
    const h = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      e.preventDefault();
      ref.current();
    };
    window.addEventListener('keydown', h, true);
    return () => window.removeEventListener('keydown', h, true);
  }, [aberto]);
}

type PedidoLiberacao = { acao: 'DESCONTO' | 'CORTESIA'; valor: number | null; motivo: string; resumo: string };

export const LiberacaoGerenteDialog: React.FC<{
  pedido: PedidoLiberacao | null;
  storeId: string;
  onResultado: (l: LiberacaoGerente | null) => void;
}> = ({ pedido, storeId, onResultado }) => (
  // O formulário só existe com a janela aberta: cada abertura começa com e-mail e senha vazios.
  <Modal isOpen={!!pedido} onClose={() => onResultado(null)} title="Liberação do gerente" size="sm">
    {pedido && <FormLiberacao pedido={pedido} storeId={storeId} onResultado={onResultado} />}
  </Modal>
);

const FormLiberacao: React.FC<{ pedido: PedidoLiberacao; storeId: string; onResultado: (l: LiberacaoGerente | null) => void }> = ({ pedido, storeId, onResultado }) => {
  const [email, setEmail] = useState('');
  const [senha, setSenha] = useState('');
  const [erro, setErro] = useState('');
  const [enviando, setEnviando] = useState(false);
  useEscSoDaJanela(true, () => { if (!enviando) onResultado(null); });

  const liberar = async () => {
    if (enviando) return;
    if (!email.trim() || !senha) { setErro('Digite o e-mail e a senha do gerente.'); return; }
    setEnviando(true);
    setErro('');
    try {
      const r = await autorizarGerente({ storeId, email: email.trim(), password: senha, acao: pedido.acao, valor: pedido.valor, motivo: pedido.motivo });
      if (r.success) { setSenha(''); onResultado(r.liberacao); return; }
      setErro(r.message);
      setSenha('');
    } finally {
      setEnviando(false);
    }
  };

  return (
    <>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void liberar(); }}>
        <p className="text-[15px] text-[var(--text)]">{pedido.resumo}</p>
        <p className="text-[13px] text-[var(--text-muted)]">Só gerente ou dono libera. Quem está no caixa continua logado.</p>
        <Input label="E-mail do gerente" type="text" autoComplete="off" autoCapitalize="none" value={email} onChange={(e) => setEmail(e.target.value)} />
        <Input label="Senha do gerente" type="password" autoComplete="new-password" value={senha} onChange={(e) => setSenha(e.target.value)} />
        {erro && <p role="alert" className="text-[13px] font-medium text-[var(--err)]">{erro}</p>}
        <div className="flex gap-2 justify-end">
          <Button type="button" variant="ghost" onClick={() => onResultado(null)} disabled={enviando}>Cancelar</Button>
          <Button type="submit" isLoading={enviando}>Liberar</Button>
        </div>
      </form>
    </>
  );
};

export type RascunhoDesconto = { tipo: TipoDesconto; valorTexto: string; motivo: MotivoDesconto | ''; motivoTexto: string; socio: string };
const RASCUNHO_VAZIO: RascunhoDesconto = { tipo: 'PERCENT', valorTexto: '', motivo: '', motivoTexto: '', socio: '' };

type PropsDesconto = {
  bruto: number;
  jaLancado: number;
  sociosConhecidos: string[];
  inicial?: RascunhoDesconto | null;
  onConfirmar: (r: RascunhoDesconto) => void;
  onCancelar: () => void;
};

export const DescontoDialog: React.FC<PropsDesconto & { aberto: boolean }> = ({ aberto, ...resto }) => (
  <Modal isOpen={aberto} onClose={resto.onCancelar} title="Desconto na conta" size="sm">
    {aberto && <FormDesconto {...resto} />}
  </Modal>
);

const FormDesconto: React.FC<PropsDesconto> = ({ bruto, jaLancado, sociosConhecidos, inicial, onConfirmar, onCancelar }) => {
  const [r, setR] = useState<RascunhoDesconto>(inicial ?? RASCUNHO_VAZIO);
  const [erro, setErro] = useState('');
  useEscSoDaJanela(true, onCancelar);

  const valor = lerValorDigitado(r.valorTexto);
  const calc = useMemo(() => calcularDesconto({ bruto, tipo: r.tipo, valor, jaLancado }), [bruto, r.tipo, valor, jaLancado]);
  const maximo = limiteDoDesconto(bruto, jaLancado);

  const confirmar = () => {
    const e = validarDescontoDigitado({ tipo: r.tipo, valor, motivo: r.motivo, motivoTexto: r.motivoTexto, socio: r.socio, bruto, jaLancado });
    if (e) { setErro(e); return; }
    onConfirmar(r);
  };

  return (
    <>
      <div className="space-y-4">
        <p className="text-[13px] text-[var(--text-muted)]">Conta: <span className="num font-semibold text-[var(--text)]">R$ {formatBRL(bruto)}</span>. O desconto sai do total a receber (taxa de serviço incluída).</p>
        <SegmentedControl
          value={r.tipo}
          onChange={(v) => setR({ ...r, tipo: v as TipoDesconto })}
          options={[{ value: 'PERCENT', label: 'Em %' }, { value: 'VALUE', label: 'Em R$' }]}
        />
        <Input
          label={r.tipo === 'PERCENT' ? 'Percentual do desconto' : 'Valor do desconto (R$)'}
          type="text" inputMode="decimal" autoComplete="off" placeholder={r.tipo === 'PERCENT' ? 'Ex.: 10' : 'Ex.: 15,00'}
          value={r.valorTexto} onChange={(e) => setR({ ...r, valorTexto: e.target.value })}
        />
        <div>
          <p className="text-[13px] font-semibold text-[var(--text-muted)] mb-2">Motivo</p>
          <div className="flex flex-wrap gap-2">
            {(Object.keys(MOTIVOS_DESCONTO) as MotivoDesconto[]).map((m) => (
              <button key={m} type="button" onClick={() => setR({ ...r, motivo: m })}
                className={`h-9 max-sm:h-11 px-4 rounded-full text-[13px] font-semibold u-motion u-press-sm ${r.motivo === m ? 'bg-[var(--brand-fill)] text-white' : 'bg-[var(--surface-2)] text-[var(--text)] hover:bg-[var(--border)]'}`}>
                {MOTIVOS_DESCONTO[m]}
              </button>
            ))}
          </div>
        </div>
        {r.motivo === 'SOCIO' && (
          <div>
            <Input label="Nome do sócio" type="text" list="socios-desconto" autoComplete="off" maxLength={60} placeholder="Quem consumiu?" value={r.socio} onChange={(e) => setR({ ...r, socio: e.target.value })} />
            <datalist id="socios-desconto">{sugerirSocios(sociosConhecidos, r.socio).map((n) => <option key={n} value={n} />)}</datalist>
          </div>
        )}
        {r.motivo === 'OUTRO' && (
          <Input label="Qual o motivo?" type="text" autoComplete="off" maxLength={MOTIVO_TEXTO_MAX} placeholder="Texto curto" value={r.motivoTexto} onChange={(e) => setR({ ...r, motivoTexto: e.target.value })} />
        )}
        <div className="rounded-[14px] bg-[var(--surface-2)] px-4 py-3 space-y-1 text-[15px]" aria-live="polite">
          <div className="flex justify-between"><span className="text-[var(--text-muted)]">Desconto</span><span className="num font-semibold">- R$ {formatBRL(calc.desconto)}</span></div>
          <div className="flex justify-between"><span className="text-[var(--text-muted)]">Fica a receber</span><span className="num font-bold">R$ {formatBRL(calc.liquido)}</span></div>
          {calc.limitado && (
            <p className="text-[12px] text-[var(--warn)] pt-1">Passou do limite: o desconto máximo é R$ {formatBRL(maximo)}, para sobrar pelo menos R$ 0,01. Conta sem cobrança é Cortesia.</p>
          )}
        </div>
        {erro && <p role="alert" className="text-[13px] font-medium text-[var(--err)]">{erro}</p>}
        <div className="flex gap-2 justify-end">
          <Button type="button" variant="ghost" onClick={onCancelar}>Cancelar</Button>
          <Button type="button" onClick={confirmar}>Pedir liberação</Button>
        </div>
      </div>
    </>
  );
};

export interface Abatimentos {
  desconto: DescontoGravado | null;
  /** Quem liberou a cortesia desta conta (null: ainda não liberada). */
  liberacaoCortesia: LiberacaoGerente | null;
  /** Total da conta depois do desconto. */
  liquido: number;
  abrirDesconto: () => void;
  removerDesconto: () => void;
  /** Troca a forma escolhida; Cortesia e Consumo sócios pedem a liberação do gerente antes. */
  escolherForma: (id: string, aplicar: (id: string) => void) => Promise<void>;
  reiniciar: () => void;
  janelas: React.ReactNode;
}

export function useAbatimentos(p: {
  storeId: string;
  loggedUser: StoreUser;
  /** Total da conta antes do desconto. */
  bruto: number;
  /** Soma das formas de pagamento já lançadas. */
  jaLancado: number;
  sociosConhecidos: string[];
  /** Atualiza o campo de valor com o que falta pagar quando o desconto muda. */
  aoMudarRestante: (restante: number) => void;
}): Abatimentos {
  const { storeId, loggedUser, bruto, jaLancado, sociosConhecidos, aoMudarRestante } = p;
  const [descontoSalvo, setDesconto] = useState<DescontoGravado | null>(null);
  const [liberacaoCortesia, setLiberacaoCortesia] = useState<LiberacaoGerente | null>(null);
  const [dialogoDesconto, setDialogoDesconto] = useState(false);
  const [rascunho, setRascunho] = useState<RascunhoDesconto | null>(null);
  const [pedido, setPedido] = useState<PedidoLiberacao | null>(null);
  const resolverRef = useRef<((l: LiberacaoGerente | null) => void) | null>(null);

  const pedirLiberacao = useCallback((ped: PedidoLiberacao) => new Promise<LiberacaoGerente | null>((resolve) => {
    // Dono, gerente e conta Master já são quem libera: sem janela. Fica gravado o nome de quem está logado.
    if (ehGerente(loggedUser)) { resolve({ autorizado_por: loggedUser.name, autorizado_por_id: loggedUser.id, autorizacao_id: null }); return; }
    resolverRef.current?.(null);
    resolverRef.current = resolve;
    setPedido(ped);
  }), [loggedUser]);

  const resolverPedido = useCallback((l: LiberacaoGerente | null) => {
    const r = resolverRef.current;
    resolverRef.current = null;
    setPedido(null);
    r?.(l);
  }, []);

  // A conta mudou (taxa de serviço, item novo, outro computador): o desconto liberado era de outro valor e deixa de valer. Pede de novo.
  const desatualizado = !!descontoSalvo && Math.abs(descontoSalvo.total_bruto - bruto) > 0.005;
  const desconto = desatualizado ? null : descontoSalvo;
  const liquido = desconto ? centavos(bruto - desconto.total_desconto) : bruto;
  useEffect(() => {
    if (desatualizado && bruto > 0) toast.info('A conta mudou. Aplique o desconto de novo.'); // conta fechada ou janela fechada: sem aviso
  }, [desatualizado, bruto]);

  // Desconto novo ou tirado: o campo de valor passa a mostrar o que falta pagar.
  const ultimoDesconto = useRef(0);
  useEffect(() => {
    const atual = desconto?.total_desconto ?? 0;
    if (atual === ultimoDesconto.current) return;
    ultimoDesconto.current = atual;
    aoMudarRestante(faltaPagar(liquido, jaLancado));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [desconto]);

  const abrirDesconto = useCallback(() => {
    if (bruto <= 0) { toast.error('A conta está sem valor.'); return; }
    setDialogoDesconto(true);
  }, [bruto]);

  const confirmarDesconto = useCallback(async (r: RascunhoDesconto) => {
    const valor = lerValorDigitado(r.valorTexto);
    const calc = calcularDesconto({ bruto, tipo: r.tipo, valor, jaLancado });
    if (calc.desconto <= 0) { toast.error('Esse desconto não tira nada da conta.'); return; }
    const motivo = r.motivo as MotivoDesconto;
    const socio = motivo === 'SOCIO' ? nomeCanonico(sociosConhecidos, r.socio) : '';
    const resumo = `Desconto de R$ ${formatBRL(calc.desconto)} (${MOTIVOS_DESCONTO[motivo]}${socio ? ` · ${socio}` : ''}) em uma conta de R$ ${formatBRL(bruto)}.`;
    const lib = await pedirLiberacao({ acao: 'DESCONTO', valor: calc.desconto, motivo: [MOTIVOS_DESCONTO[motivo], socio, r.motivoTexto.trim()].filter(Boolean).join(' · '), resumo });
    if (!lib) return;
    if (socio) lembrarSocio(storeId, socio);
    setDesconto(montarDescontoGravado({ bruto, tipo: r.tipo, valor, motivo, motivoTexto: r.motivoTexto, socio, liberacao: lib, jaLancado }));
    setRascunho(r);
    setDialogoDesconto(false);
    toast.success(`Desconto liberado por ${lib.autorizado_por}.`);
  }, [bruto, jaLancado, sociosConhecidos, pedirLiberacao, storeId]);

  const removerDesconto = useCallback(() => { setDesconto(null); setRascunho(null); }, []);

  const escolherForma = useCallback(async (id: string, aplicar: (id: string) => void) => {
    if (formaPedeLiberacao(id) && !liberacaoCortesia) {
      const nome = id === 'COURTESY_SOCIOS' ? 'Consumo sócios' : 'Cortesia';
      const lib = await pedirLiberacao({ acao: 'CORTESIA', valor: null, motivo: nome, resumo: `${nome}: o gerente precisa liberar esta forma de pagamento.` });
      if (!lib) return;
      setLiberacaoCortesia(lib);
      toast.success(`${nome} liberada por ${lib.autorizado_por}.`);
    }
    aplicar(id);
  }, [liberacaoCortesia, pedirLiberacao]);

  const reiniciar = useCallback(() => {
    setDesconto(null);
    setRascunho(null);
    setLiberacaoCortesia(null);
    setDialogoDesconto(false);
    ultimoDesconto.current = 0;
    resolverPedido(null);
  }, [resolverPedido]);

  const janelas = (
    <>
      <DescontoDialog
        aberto={dialogoDesconto} bruto={bruto} jaLancado={jaLancado} sociosConhecidos={sociosConhecidos} inicial={rascunho}
        onConfirmar={(r) => { void confirmarDesconto(r); }} onCancelar={() => setDialogoDesconto(false)}
      />
      <LiberacaoGerenteDialog pedido={pedido} storeId={storeId} onResultado={resolverPedido} />
    </>
  );

  return { desconto, liberacaoCortesia, liquido, abrirDesconto, removerDesconto, escolherForma, reiniciar, janelas };
}

/** Linha de resumo do desconto na tela de pagamento: "Desconto (Sócio · Maria) - R$ 10,00 · liberado por Fulano". */
export const rotuloDoDescontoNaTela = (d: DescontoGravado): string => `${rotuloDoDesconto(d)} · liberado por ${d.autorizado_por}`;
