'use client';
// Tamanho da letra do papel de PEDIDO (cozinha/bar) nas impressoras em modo Direto, por loja (01/12/2026).
// Grava `stores.config.tamanho_letra_pedido` (lib/tamanhoLetra.ts). "Extra grande" = sem a chave (o de sempre).
import React, { useEffect, useState } from 'react';
import { Loader2, Type } from 'lucide-react';
import { Card } from '@/components/ui';
import { toast } from '@/components/Toast';
import { fetchStoreById, updateStoreConfig } from '@/lib/api';
import { CHAVE_TAMANHO_LETRA, TAMANHOS_LETRA, lembrarTamanhoDaLoja, tamanhoDaLoja, type TamanhoLetra } from '@/lib/tamanhoLetra';
import type { Store } from '@/types';

export const TamanhoLetraCard: React.FC<{ store: Store }> = ({ store }) => {
  const [tamanho, setTamanho] = useState<TamanhoLetra>(tamanhoDaLoja(store.config));
  const [salvando, setSalvando] = useState(false);

  useEffect(() => {
    fetchStoreById(store.id).then((s) => { if (s) { setTamanho(tamanhoDaLoja(s.config)); lembrarTamanhoDaLoja(store.id, s.config); } }).catch(() => {});
  }, [store.id]);

  const trocar = async (novo: TamanhoLetra) => {
    if (novo === tamanho) return;
    setSalvando(true);
    try {
      const atual = await fetchStoreById(store.id);
      const config = { ...(atual?.config || store.config || {}) } as Record<string, unknown>;
      if (novo === 'extra') delete config[CHAVE_TAMANHO_LETRA]; else config[CHAVE_TAMANHO_LETRA] = novo;
      await updateStoreConfig(store.id, config);
      lembrarTamanhoDaLoja(store.id, config);
      setTamanho(novo);
      toast.success('Tamanho da letra salvo. Vale para os próximos pedidos.');
    } catch {
      toast.error('Não foi possível salvar agora. Tente de novo.');
    } finally {
      setSalvando(false);
    }
  };

  return (
    <Card className="p-4 space-y-3">
      <div>
        <p className="text-[15px] font-semibold text-[var(--text)] flex items-center gap-2">
          <Type size={16} className="shrink-0" /> Tamanho da letra do pedido
          {salvando && <Loader2 size={14} className="animate-spin" />}
        </p>
        <p className="text-[13px] text-[var(--text-muted)] mt-0.5">
          Papel da cozinha e do bar nas impressoras em modo Direto. Letra menor cabe mais texto por linha.
        </p>
      </div>
      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Tamanho da letra do pedido">
        {TAMANHOS_LETRA.map((t) => (
          <button
            key={t.valor}
            type="button"
            role="radio"
            aria-checked={tamanho === t.valor}
            disabled={salvando}
            onClick={() => trocar(t.valor)}
            className={`min-h-[44px] px-4 rounded-full border text-[14px] font-medium transition-colors ${tamanho === t.valor ? 'bg-[var(--brand-fill)] text-white border-[var(--brand-fill)]' : 'bg-[var(--surface)] border-[var(--border)] text-[var(--text)]'}`}
          >
            {t.rotulo}
          </button>
        ))}
      </div>
    </Card>
  );
};
