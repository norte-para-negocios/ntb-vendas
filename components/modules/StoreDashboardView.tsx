'use client';
import { abertoDesde } from '@/lib/turnoRotulo';
import React, { useEffect, useMemo, useState } from 'react';
import { Card, Input } from '@/components/ui';
import { Order, TableSession, OrderRating, OperatorCheckin, Table, TableStatus, OrderStatus, Category, CategoryGroup } from '@/types';
import { rankingDeProdutos, opcoesDoFiltro, filtroDoValor } from '@/lib/rankingProdutos';
import { BarChart3, Receipt, CheckCircle, Clock, Users, Coffee, TrendingUp, TrendingDown, Star, Wallet, ArrowRight, AlertTriangle } from 'lucide-react';
import {
    LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip as RechartsTooltip, ResponsiveContainer,
    BarChart, Bar, PieChart, Pie, Cell, Legend
} from 'recharts';
import { subDays, subMonths, isAfter, isBefore, isSameDay, isSameWeek, isSameMonth, format, differenceInMinutes } from 'date-fns';
import { ptBR } from 'date-fns/locale';
import { getPaymentMethodLabel, getOrderItemDisplayName } from '@/lib/labels';
import { formatBRL, getOrderDisplayTotal, calculateMargin, filterLowStockProducts, compareProductQuantities, averageStats } from '@/lib/calc';
import { AnimatedNumber } from '@/components/AnimatedNumber';
import { formatDuration } from '@/lib/formatDuration';
import { instanteDoPagamento } from '@/lib/faturamento';
import { fetchMenu, fetchCheckinsHistory, fetchOpenCashShifts, fetchTables, fetchActiveOrdersForTables, fetchLowStockAlerts, LowStockAlert, CashShift } from '@/lib/api';

// 4 cores por token semântico (--ok/--warn/--info/--brand) + 2 literais extras,
// pois "Formas de Pagamento" pode ter até 6 fatias distintas (CREDIT/DEBIT/PIX/
// CASH/COURTESY/MULTIPLE, ver lib/labels.ts PAYMENT_METHOD_LABELS) — mais que os
// 4 tokens disponíveis.
const COLORS = ['var(--brand)', 'var(--ok)', 'var(--info)', 'var(--warn)', 'var(--err)', 'var(--text-muted)'];

// Pedidos/sessões acima disso são tratados como outlier (ex.: mesa esquecida aberta, pedido travado)
// e excluídos da média para não distorcer o número exibido.
const MAX_REASONABLE_DELIVERY_MINUTES = 240;
const MAX_REASONABLE_TABLE_MINUTES = 480;

// SVG inline decorativo — não usa Recharts de propósito (Recharts já é
// usado no resto do arquivo, mas é pesado demais pra um sparkline de
// 7 pontos sem eixo/tooltip/legenda; um polyline puro é mais barato e
// mais simples de posicionar atrás do número do card).
function Sparkline({ values, color }: { values: number[]; color: string }) {
    const max = Math.max(...values, 1);
    const min = Math.min(...values, 0);
    const range = max - min || 1;
    const width = 100;
    const height = 32;
    const points = values
        .map((v, i) => {
            const x = (i / (values.length - 1)) * width;
            const y = height - ((v - min) / range) * height;
            return `${x},${y}`;
        })
        .join(' ');
    return (
        <svg
            viewBox={`0 0 ${width} ${height}`}
            preserveAspectRatio="none"
            className="absolute top-5 right-5 w-20 h-7 opacity-40 pointer-events-none"
        >
            <polyline points={points} fill="none" stroke={color} strokeWidth="2" />
        </svg>
    );
}

// Estado vazio único dos gráficos e listas (22/10/2026): antes cada um tinha um "Sem dados" solto no canto,
// a pizza vazia virava um quadro em branco e o mapa de calor sumia. `compacto` = listas e cartões sem altura fixa.
function SemDados({ texto = 'Sem dados no período', compacto = false }: { texto?: string; compacto?: boolean }) {
    return (
        <div className={`${compacto ? 'py-6' : 'h-full'} flex flex-col items-center justify-center gap-2 text-center`}>
            <span className="w-10 h-10 grid place-items-center rounded-full bg-[var(--surface-2)]">
                <BarChart3 size={18} className="text-[var(--text-muted)]" />
            </span>
            <p className="text-[15px] font-medium text-[var(--text)]">{texto}</p>
            <p className="text-[13px] text-[var(--text-muted)]">Troque o período no filtro acima.</p>
        </div>
    );
}

export const StoreDashboardView: React.FC<{
    sales: Order[];
    tableSessions: TableSession[];
    ratings: OrderRating[];
    storeId?: string;
    onNavigateToOperatorHistory?: () => void;
}> = ({ sales: vendasDoServidor, tableSessions, ratings, storeId, onNavigateToOperatorHistory }) => {
    // F-02: o Resumo conta a venda no dia do PAGAMENTO, não no dia em que o pedido foi aberto. `created_at` aqui vira o instante do pagamento
    // (pago_em; conta antiga sem ele segue valendo o dia em que abriu). Só esta tela olha para isso; a venda original não é alterada.
    const sales = useMemo(() => vendasDoServidor.map((o) => ({ ...o, created_at: instanteDoPagamento(o) || o.created_at })), [vendasDoServidor]);
    const [periodType, setPeriodType] = useState<'custom' | 'today' | 'week' | 'month' | 'year'>('custom');
    const [periodDays, setPeriodDays] = useState<number>(90);

    // Fase 4, Task 11 (plano "Fora do Cardápio"): "o que já é seu, visível de
    // longe" — não é dado novo, é reunir 3 chamadas que já existiam
    // espalhadas (ponto pessoal, turno de caixa, histórico por operador)
    // numa única visão de topo. `storeId` é opcional pra não quebrar quem
    // ainda não passa essa prop (nenhum call site hoje, mas mantém o
    // componente utilizável isoladamente/em teste sem storeId).
    const [workingNow, setWorkingNow] = useState<OperatorCheckin[]>([]);
    // Migration 062 ("caixa por operador"): pode haver mais de um turno
    // aberto ao mesmo tempo agora (um por operador) — esta é uma tela
    // gerencial (dono/universal olhando o resumo do dia), então mostra
    // TODOS os turnos abertos, não "o" turno (fetchOpenCashShifts, plural).
    const [openShifts, setOpenShifts] = useState<(CashShift & { operator_name: string | null })[]>([]);
    const [isLoadingTodayCard, setIsLoadingTodayCard] = useState(false);

    useEffect(() => {
        if (!storeId) return;
        let cancelled = false;
        setIsLoadingTodayCard(true);
        Promise.all([fetchCheckinsHistory(storeId), fetchOpenCashShifts(storeId)])
            .then(([checkins, shifts]) => {
                if (cancelled) return;
                setWorkingNow(checkins.filter(c => !c.checkout_at));
                setOpenShifts(shifts);
            })
            .finally(() => { if (!cancelled) setIsLoadingTodayCard(false); });
        return () => { cancelled = true; };
    }, [storeId]);

    // Fase 4, Task 12 (plano "Fora do Cardápio"): "alertas que avisam antes"
    // — mesa ocupada sem pedido novo há mais de 40min. `Table` não tem
    // `updated_at` (ver types/index.ts), então o sinal usado é o
    // `created_at` do item mais recente entre os pedidos ativos da mesa —
    // mais fiel ao que "sem pedido novo" realmente significa do que
    // qualquer timestamp de atualização de status da mesa em si.
    const STALE_TABLE_MINUTES = 40;
    const [staleTables, setStaleTables] = useState<{ number: number; minutesSinceLastItem: number }[]>([]);
    // Alerta de estoque baixo (2026-10-03): vem do ntb-estoque, vazio sem integração/limites.
    const [lowStock, setLowStock] = useState<LowStockAlert[]>([]);
    useEffect(() => {
        if (!storeId) return;
        let ativo = true;
        fetchLowStockAlerts(storeId).then((a) => { if (ativo) setLowStock(a); });
        return () => { ativo = false; };
    }, [storeId]);

    useEffect(() => {
        if (!storeId) return;
        let cancelled = false;
        Promise.all([fetchTables(storeId), fetchActiveOrdersForTables(storeId)])
            .then(([allTables, activeOrders]) => {
                if (cancelled) return;
                const nowMs = Date.now();
                const stale = allTables
                    .filter(t => t.status === TableStatus.OCCUPIED || t.status === TableStatus.WAITING_BILL)
                    .map(t => {
                        const items = activeOrders.filter(o => o.table_id === t.id).flatMap(o => o.order_items || []);
                        if (items.length === 0) return null;
                        const lastItemMs = Math.max(...items.map(i => new Date(i.created_at).getTime()));
                        const minutesSinceLastItem = Math.round((nowMs - lastItemMs) / 60000);
                        return minutesSinceLastItem >= STALE_TABLE_MINUTES ? { number: t.number, minutesSinceLastItem } : null;
                    })
                    .filter((v): v is { number: number; minutesSinceLastItem: number } => v !== null)
                    .sort((a, b) => b.minutesSinceLastItem - a.minutesSinceLastItem);
                setStaleTables(stale);
            });
        return () => { cancelled = true; };
    }, [storeId]);

    const now = new Date();

    const dailySales = sales.filter(s => isSameDay(new Date(s.created_at), now));
    const weeklySales = sales.filter(s => isSameWeek(new Date(s.created_at), now, { locale: ptBR }));
    const monthlySales = sales.filter(s => isSameMonth(new Date(s.created_at), now));

    const dailyTableSessions = tableSessions.filter(s => isSameDay(new Date(s.opened_at), now));
    const weeklyTableSessions = tableSessions.filter(s => isSameWeek(new Date(s.opened_at), now, { locale: ptBR }));
    const monthlyTableSessions = tableSessions.filter(s => isSameMonth(new Date(s.opened_at), now));

    // Fase 4, Task 12: "cancelamento acima do normal hoje" — % de itens
    // cancelados hoje vs. a média dos últimos 7 dias (excluindo hoje).
    // `sales` só traz pedidos `delivered` (fetch_sales_history_secure), mas
    // os `order_items` embutidos não são filtrados por status — um item
    // cancelado dentro de um pedido por outro lado entregue continua
    // aparecendo aqui, que é exatamente o dado que esse alerta precisa, sem
    // RPC nova. Não cobre pedido INTEIRO cancelado (esses nunca entram em
    // `sales`), mas isso é uma fatia pequena e o plano já aceita esse
    // recorte pra não exigir busca extra.
    const cancellationRateAlert = useMemo(() => {
        const cancelRateOf = (orders: Order[]) => {
            const items = orders.flatMap(o => o.order_items || []);
            if (items.length === 0) return null;
            const canceled = items.filter(i => i.status === OrderStatus.CANCELED).length;
            return canceled / items.length;
        };
        const todayRate = cancelRateOf(dailySales);
        if (todayRate === null || todayRate === 0) return null;
        const last7DaysSales = sales.filter(s => {
            const d = new Date(s.created_at);
            return isAfter(d, subDays(now, 7)) && !isSameDay(d, now);
        });
        const avgRate = cancelRateOf(last7DaysSales);
        // Sem histórico de comparação (loja nova/poucos dias) — não dá pra
        // dizer "acima do normal" sem uma base, então o alerta fica calado
        // em vez de arriscar um falso positivo.
        if (avgRate === null) return null;
        // "Acima do normal" = pelo menos o dobro da média — limiar simples
        // de propósito (sem modelo estatístico, ver escopo reduzido do
        // plano), e só dispara se a média não for desprezível (>=1%) pra
        // não alarmar por causa de ruído de amostra pequena.
        if (avgRate >= 0.01 && todayRate >= avgRate * 2) {
            return { todayRate, avgRate };
        }
        return null;
    }, [sales, dailySales, now]);

    const calcStats = (orders: Order[]) => {
        // Acumula em centavos inteiros para evitar erro de arredondamento de ponto flutuante somando muitos pedidos.
        const totalCents = orders.reduce((sum, o) => {
            return sum + Math.round(getOrderDisplayTotal(o) * 100);
        }, 0);
        const total = totalCents / 100;
        // Conta fechada em zero (tudo cancelado) ou 100% cortesia não é venda (08/10/2026, lib/faturamento.ts).
        const count = orders.filter(o => getOrderDisplayTotal(o) > 0).length;
        const ticket = count > 0 ? Math.round(totalCents / count) / 100 : 0;
        const tableOrders = orders.filter(o => o.order_type === 'table').length;
        return { total, count, ticket, tableOrders };
    };

    const dailyStats = calcStats(dailySales);
    const weeklyStats = calcStats(weeklySales);
    const monthlyStats = calcStats(monthlySales);

    // Task 2 (refresh visual, 2026-09-08): série diária pros últimos 7 dias,
    // só pra desenhar a sparkline decorativa no card "Hoje" — mesma fonte de
    // dado (`sales`) já carregada, nenhuma busca nova. Um dia sem venda vira
    // 0 (não é omitido), senão a linha da sparkline distorceria a posição
    // dos outros pontos.
    const last7DaysTotals = useMemo(() => {
        const days: number[] = [];
        for (let i = 6; i >= 0; i--) {
            const day = subDays(now, i);
            const dayTotal = sales
                .filter(s => isSameDay(new Date(s.created_at), day))
                .reduce((sum, o) => sum + getOrderDisplayTotal(o), 0);
            days.push(dayTotal);
        }
        return days;
    }, [sales, now]);

    // Sparkline só faz sentido com pelo menos 2 dias com venda de verdade —
    // com 0 ou 1, uma "linha" não comunica tendência nenhuma.
    const hasEnoughDataForSparkline = last7DaysTotals.filter(v => v > 0).length >= 2;

    // Comparação dos 3 blocos fixos do topo com o período anterior
    // equivalente (ontem / semana passada / mês passado) — mesma base de
    // `sales` já carregada, sem busca extra.
    const yesterday = subDays(now, 1);
    const prevDailyStats = calcStats(sales.filter(s => isSameDay(new Date(s.created_at), yesterday)));
    const lastWeekRef = subDays(now, 7);
    const prevWeeklyStats = calcStats(sales.filter(s => isSameWeek(new Date(s.created_at), lastWeekRef, { locale: ptBR })));
    const lastMonthRef = subMonths(now, 1);
    const prevMonthlyStats = calcStats(sales.filter(s => isSameMonth(new Date(s.created_at), lastMonthRef)));

    const periodSales = useMemo(() => {
        if (periodType === 'today') return dailySales;
        if (periodType === 'week') return weeklySales;
        if (periodType === 'month') return monthlySales;
        if (periodType === 'year') return sales.filter(s => new Date(s.created_at).getFullYear() === now.getFullYear());
        const periodStartDate = subDays(now, periodDays);
        return sales.filter(s => isAfter(new Date(s.created_at), periodStartDate));
    }, [sales, periodType, periodDays, dailySales, weeklySales, monthlySales, now]);

    const periodStats = calcStats(periodSales);

    const previousPeriodSales = useMemo(() => {
        if (periodType === 'today') {
            const yesterday = subDays(now, 1);
            return sales.filter(s => isSameDay(new Date(s.created_at), yesterday));
        }
        if (periodType === 'week') {
            const lastWeek = subDays(now, 7);
            return sales.filter(s => isSameWeek(new Date(s.created_at), lastWeek, { locale: ptBR }));
        }
        if (periodType === 'month') {
            const lastMonth = subMonths(now, 1);
            return sales.filter(s => isSameMonth(new Date(s.created_at), lastMonth));
        }
        if (periodType === 'year') {
            return sales.filter(s => new Date(s.created_at).getFullYear() === now.getFullYear() - 1);
        }
        // custom: os periodDays dias imediatamente antes da janela atual
        const currentStart = subDays(now, periodDays);
        const previousStart = subDays(currentStart, periodDays);
        return sales.filter(s => {
            const d = new Date(s.created_at);
            return isAfter(d, previousStart) && isBefore(d, currentStart);
        });
    }, [sales, periodType, periodDays, now]);

    const previousPeriodStats = calcStats(previousPeriodSales);

    // Comparação "mesmo dia da semana" (só no filtro Hoje): média dos últimos 4 mesmos dias (sábado x sábados),
    // que não distorce como "ontem" em restaurante. Dia sem nenhuma venda não entra na média.
    const [compareMode, setCompareMode] = useState<'previous' | 'weekday'>('previous');
    const weekdayBaseline = useMemo(() => averageStats(
        [1, 2, 3, 4]
            .map((k) => calcStats(sales.filter((o) => isSameDay(new Date(o.created_at), subDays(now, 7 * k)))))
            .filter((st) => st.count > 0),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    ), [sales, now]);
    const usandoDiaSemana = periodType === 'today' && compareMode === 'weekday' && weekdayBaseline !== null;
    const comparisonStats = usandoDiaSemana ? weekdayBaseline! : previousPeriodStats;
    const comparisonLabel = usandoDiaSemana
        ? `vs. média dos últimos ${weekdayBaseline!.days} ${format(now, 'EEEE', { locale: ptBR })}s`
        : 'vs. período anterior';

    // undefined = sem base de comparação (período anterior sem nenhuma venda),
    // não mostra a variação em vez de dividir por zero.
    const percentChange = (current: number, previous: number): number | undefined => {
        if (previous === 0) return undefined;
        return ((current - previous) / previous) * 100;
    };

    const ChangeBadge = ({ value, label = 'vs. período anterior' }: { value: number | undefined; label?: string }) => {
        if (value === undefined) return null;
        const isUp = value >= 0;
        const Icon = isUp ? TrendingUp : TrendingDown;
        return (
            <span className="inline-flex items-center gap-1 text-[13px] text-[var(--text-muted)]">
                <span className={`inline-flex items-center gap-0.5 font-semibold num ${isUp ? 'text-[var(--ok)]' : 'text-[var(--err)]'}`}>
                    <Icon size={14} />
                    {isUp ? '+' : ''}{value.toFixed(1).replace('.', ',')}%
                </span>
                {label}
            </span>
        );
    };

    const periodRatings = useMemo(() => {
        if (periodType === 'today') return ratings.filter(r => isSameDay(new Date(r.created_at), now));
        if (periodType === 'week') return ratings.filter(r => isSameWeek(new Date(r.created_at), now, { locale: ptBR }));
        if (periodType === 'month') return ratings.filter(r => isSameMonth(new Date(r.created_at), now));
        if (periodType === 'year') return ratings.filter(r => new Date(r.created_at).getFullYear() === now.getFullYear());
        const periodStartDate = subDays(now, periodDays);
        return ratings.filter(r => isAfter(new Date(r.created_at), periodStartDate));
    }, [ratings, periodType, periodDays, now]);

    const avgRating = periodRatings.length > 0
        ? periodRatings.reduce((sum, r) => sum + r.stars, 0) / periodRatings.length
        : 0;

    const periodTableSessions = useMemo(() => {
        if (periodType === 'today') return dailyTableSessions;
        if (periodType === 'week') return weeklyTableSessions;
        if (periodType === 'month') return monthlyTableSessions;
        if (periodType === 'year') return tableSessions.filter(s => new Date(s.opened_at).getFullYear() === now.getFullYear());
        const periodStartDate = subDays(now, periodDays);
        return tableSessions.filter(s => isAfter(new Date(s.opened_at), periodStartDate));
    }, [tableSessions, periodType, periodDays, dailyTableSessions, weeklyTableSessions, monthlyTableSessions, now]);

    const salesByDay = useMemo(() => {
        // Agrupa por chave yyyy-MM-dd (nao so dd/MM) para nao colidir datas de anos diferentes.
        const map = new Map<string, { label: string; total: number }>();
        periodSales.forEach(o => {
            const d = new Date(o.created_at);
            const key = format(d, 'yyyy-MM-dd');
            const total = getOrderDisplayTotal(o);
            const existing = map.get(key);
            map.set(key, { label: format(d, 'dd/MM'), total: (existing?.total || 0) + total });
        });
        return Array.from(map.entries())
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([, v]) => ({ date: v.label, total: v.total }));
    }, [periodSales]);

    const paymentMethods = useMemo(() => {
        const map = new Map<string, number>();
        periodSales.forEach(o => {
            if (getOrderDisplayTotal(o) <= 0) return; // conta zerada/100% cortesia não é venda
            const method = getPaymentMethodLabel(o.payment_method);
            map.set(method, (map.get(method) || 0) + 1);
        });
        return Array.from(map.entries()).map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value);
    }, [periodSales]);

    // Assinatura dos adicionais escolhidos, mesmo princípio de `optionsSignature` em
    // context/AppContext.tsx (dedup do carrinho) — mas aqui a fonte é o snapshot
    // `order_items.selected_options` (sem ids), então a assinatura é por `name`
    // ordenado em vez de `option_id`.
    const optionsSignature = (opts?: { name: string }[]) => (opts || []).map(o => o.name).slice().sort().join('|');

    // Mais e menos vendidos com filtro de categoria (Andrey, 20/10/2026): lib/rankingProdutos.ts.
    const [categoriasMenu, setCategoriasMenu] = useState<Category[]>([]);
    const [gruposMenu, setGruposMenu] = useState<CategoryGroup[]>([]);
    const [filtroRanking, setFiltroRanking] = useState('todas');
    useEffect(() => {
        if (!storeId) return;
        let vivo = true;
        // false = sempre da rede: a cópia rápida (corrida de 1,5 s) volta sem grupos e o filtro perderia "Grupo (todas)".
        fetchMenu(storeId, false).then(({ categories, categoryGroups }) => {
            if (!vivo) return;
            setCategoriasMenu(categories || []);
            setGruposMenu(categoryGroups || []);
        }).catch(() => { /* sem cardápio: o filtro fica só com "Todas" */ });
        return () => { vivo = false; };
    }, [storeId]);
    const opcoesRanking = useMemo(() => opcoesDoFiltro(categoriasMenu, gruposMenu), [categoriasMenu, gruposMenu]);
    const productStats = useMemo(
        () => rankingDeProdutos(periodSales, categoriasMenu, filtroDoValor(filtroRanking)),
        [periodSales, categoriasMenu, filtroRanking],
    );

    // Comparativo de produtos vs. período anterior (relatórios comparativos).
    const productMovers = useMemo(() => {
        const quantities = (list: typeof periodSales) => {
            const map = new Map<string, { key: string; name: string; qty: number }>();
            list.forEach(o => o.order_items?.forEach(i => {
                if (!i.product || i.status === 'canceled' || i.product.fee_type) return;
                const key = `${i.product_id}::${optionsSignature(i.selected_options)}`;
                const existing = map.get(key) || { key, name: getOrderItemDisplayName(i), qty: 0 };
                existing.qty += i.quantity;
                map.set(key, existing);
            }));
            return Array.from(map.values());
        };
        return compareProductQuantities(quantities(periodSales), quantities(previousPeriodSales));
    }, [periodSales, previousPeriodSales]);

    const tableSales = periodSales.filter(s => s.order_type === 'table');
    const tableOccupations = tableSales.length;

    const tableOccupationsByHour = useMemo(() => {
        if (tableSales.length === 0) return [];
        const map = new Map<number, number>();
        let minHour = 23, maxHour = 0;
        tableSales.forEach(o => {
            const hour = new Date(o.created_at).getHours();
            map.set(hour, (map.get(hour) || 0) + 1);
            if (hour < minHour) minHour = hour;
            if (hour > maxHour) maxHour = hour;
        });
        // Mostra so a faixa de horas com movimento real, em vez de sempre 24 barras fixas.
        const result: { hour: string; count: number }[] = [];
        for (let h = minHour; h <= maxHour; h++) result.push({ hour: `${h}h`, count: map.get(h) || 0 });
        return result;
    }, [tableSales]);

    // Fase 4, Task 13 (plano "Fora do Cardápio"): "mapa de calor de ocupação
    // por hora" já existia só num eixo (hora do dia); cruza com o dia da
    // semana também. Mesma faixa de horas do gráfico de barras acima
    // (minHour..maxHour com movimento real), reaproveitando `tableSales` —
    // sem chamada nova, é o mesmo dado visto por outro ângulo.
    const DAY_LABELS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
    const occupancyHeatmap = useMemo(() => {
        if (tableSales.length === 0) return { hours: [] as number[], grid: [] as number[][], max: 0 };
        let minHour = 23, maxHour = 0;
        const counts = new Map<string, number>(); // key `${day}-${hour}`
        tableSales.forEach(o => {
            const d = new Date(o.created_at);
            const day = d.getDay();
            const hour = d.getHours();
            if (hour < minHour) minHour = hour;
            if (hour > maxHour) maxHour = hour;
            const key = `${day}-${hour}`;
            counts.set(key, (counts.get(key) || 0) + 1);
        });
        const hours: number[] = [];
        for (let h = minHour; h <= maxHour; h++) hours.push(h);
        let max = 0;
        const grid = DAY_LABELS.map((_, day) => hours.map(h => {
            const v = counts.get(`${day}-${h}`) || 0;
            if (v > max) max = v;
            return v;
        }));
        return { hours, grid, max };
    }, [tableSales]);

    // Fase 4, Task 13: funil simples do período filtrado — mesas abertas
    // (periodTableSessions) → mesas que chegaram a ter pedido (algum pedido
    // de mesa criado dentro da janela aberta→fechada da sessão) → mesas
    // fechadas (closed_at presente — fechar mesa neste app sempre passa por
    // RECEBER & FINALIZAR, então "fechada" já implica "com pagamento").
    const funnelStats = useMemo(() => {
        const opened = periodTableSessions.length;
        const withOrder = periodTableSessions.filter(s => tableSales.some(o =>
            o.table_id === s.table_id &&
            isAfter(new Date(o.created_at), new Date(s.opened_at)) &&
            (!s.closed_at || isBefore(new Date(o.created_at), new Date(s.closed_at)))
        )).length;
        const closed = periodTableSessions.filter(s => s.closed_at).length;
        return { opened, withOrder, closed };
    }, [periodTableSessions, tableSales]);

    const avgDeliveryTime = useMemo(() => {
        let totalMins = 0; let count = 0; let excluded = 0;
        periodSales.forEach(o => {
            if (!o.updated_at) return;
            const mins = differenceInMinutes(new Date(o.updated_at), new Date(o.created_at));
            if (mins > MAX_REASONABLE_DELIVERY_MINUTES) { excluded++; return; }
            totalMins += mins; count++;
        });
        return { avg: count > 0 ? Math.round(totalMins / count) : 0, excluded };
    }, [periodSales]);

    // Tempo de mesa vem de table_sessions (abertura -> fechamento real), não mais
    // reaproveitando updated_at/created_at do pedido (que mede o pedido, não a mesa).
    const avgTableTime = useMemo(() => {
        let totalMins = 0; let count = 0; let excluded = 0;
        periodTableSessions.forEach(s => {
            if (!s.closed_at) return;
            const mins = differenceInMinutes(new Date(s.closed_at), new Date(s.opened_at));
            if (mins > MAX_REASONABLE_TABLE_MINUTES) { excluded++; return; }
            totalMins += mins; count++;
        });
        return { avg: count > 0 ? Math.round(totalMins / count) : 0, excluded };
    }, [periodTableSessions]);

    const counterSales = periodSales.filter(s => s.order_type === 'counter');
    const counterStats = calcStats(counterSales);

    const StatCard = ({ title, value, subtitle, icon: Icon, accentColor }: any) => (
        <Card accentColor={accentColor} className="u-grow-in u-card p-5">
            <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                    <p className="text-[13px] font-medium text-[var(--text-muted)]">{title}</p>
                    {/* nowrap: em 3 colunas o "R$" quebrava sozinho na linha de cima. */}
                    <h3 className="text-[26px] @6xl:text-[28px] leading-tight font-bold tracking-[-0.02em] text-[var(--text)] mt-1 num whitespace-nowrap">{value}</h3>
                    {subtitle && <p className="text-[13px] text-[var(--text-muted)] mt-1">{subtitle}</p>}
                </div>
                <div className="w-9 h-9 grid place-items-center rounded-full bg-[var(--surface-2)] flex-shrink-0">
                    <Icon size={17} className="text-[var(--text-muted)]" />
                </div>
            </div>
        </Card>
    );

    const cardCls = 'p-5 bg-[var(--surface)]';
    const h4Cls = 'text-[15px] font-semibold text-[var(--text)] mb-4';
    const h2Cls = 'text-[22px] font-bold tracking-[-0.015em] text-[var(--text)]';
    const h3Cls = 'text-[17px] font-semibold text-[var(--text)] mb-3 flex items-center gap-2';
    const tooltipStyle = { background: 'var(--surface)', border: 'none', borderRadius: 12, boxShadow: 'var(--shadow-md)', color: 'var(--text)' };

    // Reunião 21/10/2026 (André e Ramon, visão do gerente): "sempre trazer o que é prioritário pra cima".
    // Ordem: 1) quanto vendeu (faturamento, ticket, nº de pedidos); 2) gestão (vendas por dia, formas de
    // pagamento, mais/menos vendidos, balcão, margem); 3) detalhamento (hora a hora, ocupação, tempos,
    // funil, avaliações). Grades por container query (@container): a largura útil depende da barra
    // lateral e do menu da Administração, não só da tela. `data-painel-largo` deixa o <main> do
    // StoreModule mais largo em monitor grande só nesta aba.
    return (
        <div className="@container space-y-8" data-painel-largo>
            {/* 1. Quanto vendeu — primeira dobra */}
            <section>
                <h2 className={`${h2Cls} mb-4`}>Faturamento bruto</h2>
                <div className="grid grid-cols-1 @2xl:grid-cols-3 gap-4">
                    {[
                        { label: 'Hoje', stats: dailyStats, prev: prevDailyStats, prevLabel: 'vs. ontem', accent: 'var(--brand)' },
                        { label: 'Esta semana', stats: weeklyStats, prev: prevWeeklyStats, prevLabel: 'vs. semana passada', accent: 'var(--info)' },
                        { label: 'Este mês', stats: monthlyStats, prev: prevMonthlyStats, prevLabel: 'vs. mês passado', accent: 'var(--ok)' },
                    ].map(({ label, stats, prev, prevLabel, accent }, i) => (
                        <Card key={label} accentColor={accent} className={`${cardCls} u-grow-in u-card relative overflow-hidden`} style={{ animationDelay: `${i * 60}ms` }}>
                            {label === 'Hoje' && hasEnoughDataForSparkline && (
                                <Sparkline values={last7DaysTotals} color="var(--brand)" />
                            )}
                            <div className="flex items-center justify-between mb-2">
                                <h3 className="text-[13px] font-medium text-[var(--text-muted)]">{label}</h3>
                            </div>
                            {/* Total em destaque tipográfico (número grande primeiro,
                                leitura de relance) + variação vs. o período anterior
                                equivalente logo abaixo. */}
                            <p className="text-[30px] leading-tight font-bold tracking-[-0.02em] num text-[var(--text)]">R$ <AnimatedNumber value={stats.total} format={formatBRL} /></p>
                            <div className="min-h-[18px] mb-3">
                                <ChangeBadge value={percentChange(stats.total, prev.total)} label={prevLabel} />
                            </div>
                            <div className="space-y-2 border-t border-[var(--border)] pt-3">
                                <div className="flex justify-between items-center">
                                    <span className="flex items-center gap-1.5 text-[15px] text-[var(--text-muted)]"><TrendingUp size={13} /> Ticket médio</span>
                                    <span className="font-medium text-[var(--text)] num">R$ <AnimatedNumber value={stats.ticket} format={formatBRL} /></span>
                                </div>
                                <div className="flex justify-between items-center">
                                    <span className="flex items-center gap-1.5 text-[15px] text-[var(--text-muted)]"><Coffee size={13} /> Pedidos</span>
                                    <span className="font-medium text-[var(--text)] num">{stats.count}</span>
                                </div>
                                <div className="flex justify-between items-center">
                                    <span className="flex items-center gap-1.5 text-[15px] text-[var(--text-muted)]"><Users size={13} /> Pedidos de mesa</span>
                                    <span className="font-medium text-[var(--text)] num">{stats.tableOrders}</span>
                                </div>
                            </div>
                        </Card>
                    ))}
                </div>
            </section>

            {/* Fase 4, Task 12: alertas que avisam antes — só renderiza a
                seção quando existe pelo menos um alerta, pra não ocupar
                espaço em dia normal. */}
            {(staleTables.length > 0 || cancellationRateAlert || lowStock.length > 0) && (
                <section>
                    <Card className="u-grow-in u-card overflow-hidden">
                        <div className="px-5 pt-4 pb-2 flex items-baseline justify-between gap-3">
                            <h3 className="text-[15px] font-semibold text-[var(--text)]">Atenção</h3>
                            {staleTables.length > 0 && (
                                <span className="text-[13px] text-[var(--text-muted)]">
                                    {staleTables.length} {staleTables.length === 1 ? 'mesa sem pedido novo' : 'mesas sem pedido novo'}
                                </span>
                            )}
                        </div>
                        <ul className="divide-y divide-[var(--border)]">
                    {staleTables.map(t => (
                        <li key={t.number} className="flex items-center gap-3 px-5 py-3 text-[15px]">
                            <AlertTriangle size={17} className="text-[var(--warn)] shrink-0" />
                            <p className="text-[var(--text)] flex-1 min-w-0">
                                <span className="font-semibold">Mesa {t.number}</span>
                                <span className="text-[var(--text-muted)]"> · sem pedido novo há </span>
                                <span className="num">{formatDuration(t.minutesSinceLastItem)}</span>
                                <span className="text-[var(--text-muted)] max-sm:hidden"> — pode estar esquecida</span>
                            </p>
                        </li>
                    ))}
                    {lowStock.length > 0 && (
                        <li className="flex items-start gap-3 px-5 py-3 text-[15px]">
                            <AlertTriangle size={17} className="text-[var(--warn)] shrink-0 mt-0.5" />
                            <div className="text-[var(--text)] flex-1 min-w-0">
                                <p className="font-semibold">Estoque baixo ({lowStock.length})</p>
                                <ul className="mt-1 space-y-0.5">
                                    {lowStock.slice(0, 8).map((p) => (
                                        <li key={p.name} className="text-[14px] text-[var(--text-muted)]">
                                            {p.name}: <span className="num text-[var(--text)]">{p.stock}</span> (limite {p.threshold})
                                        </li>
                                    ))}
                                    {lowStock.length > 8 && <li className="text-[14px] text-[var(--text-muted)]">e mais {lowStock.length - 8}…</li>}
                                </ul>
                            </div>
                        </li>
                    )}
                    {cancellationRateAlert && (
                        <li className="flex items-center gap-3 px-5 py-3 text-[15px]">
                            <AlertTriangle size={17} className="text-[var(--err)] shrink-0" />
                            <p className="text-[var(--text)]">
                                <span className="font-semibold">Cancelamento acima do normal hoje:</span>{' '}
                                {(cancellationRateAlert.todayRate * 100).toFixed(0)}% dos itens, vs. média de{' '}
                                {(cancellationRateAlert.avgRate * 100).toFixed(0)}% nos últimos 7 dias.
                            </p>
                        </li>
                    )}
                        </ul>
                    </Card>
                </section>
            )}

            {/* Fase 4, Task 11: "Hoje na loja" — só aparece com storeId (quem
                monta este componente sem essa prop continua vendo o dashboard
                normal, sem esse card). */}
            {storeId && (
                <section>
                    <Card className={`${cardCls} u-grow-in u-card`}>
                        <div className="flex items-center justify-between mb-3">
                            <h3 className={h4Cls + ' mb-0'}>Hoje na loja</h3>
                            {isLoadingTodayCard && <span className="text-[13px] text-[var(--text-muted)]">Atualizando...</span>}
                        </div>
                        <div className="grid grid-cols-1 @2xl:grid-cols-3 gap-4">
                            <div>
                                <p className="text-[13px] font-medium text-[var(--text-muted)] mb-2 flex items-center gap-1.5">
                                    <Users size={13} /> Trabalhando agora
                                </p>
                                {workingNow.length === 0 ? (
                                    <p className="text-sm text-[var(--text-muted)]">Ninguém bateu ponto ainda.</p>
                                ) : (
                                    <ul className="space-y-1">
                                        {workingNow.map(c => (
                                            <li key={c.id} className="text-[15px] font-medium text-[var(--text)] flex items-center gap-2">
                                                <span className="h-2 w-2 rounded-full bg-[var(--ok-fill)] shrink-0" />
                                                {c.user_name} <span className="text-[var(--text-muted)] font-normal">(trabalhando)</span>
                                            </li>
                                        ))}
                                    </ul>
                                )}
                            </div>
                            <div>
                                <p className="text-[13px] font-medium text-[var(--text-muted)] mb-2 flex items-center gap-1.5">
                                    <Wallet size={13} /> {openShifts.length > 1 ? `Turnos de caixa (${openShifts.length})` : 'Turno de caixa'}
                                </p>
                                {openShifts.length > 0 ? (
                                    <ul className="space-y-1">
                                        {openShifts.map((s) => (
                                            <li key={s.id} className="text-[15px] text-[var(--text)] flex items-baseline gap-2">
                                                <span className="h-2 w-2 rounded-full bg-[var(--ok-fill)] shrink-0 translate-y-[-1px]" />
                                                <span><span className="font-medium">Aberto</span>
                                                {` — ${s.operator_name || 'Equipe'}`} desde{' '}
                                                {abertoDesde(s.opened_at)}
                                                <span className="text-[var(--text-muted)]">{' · '}fundo R$ {formatBRL(s.opening_float)}</span></span>
                                            </li>
                                        ))}
                                    </ul>
                                ) : (
                                    <p className="text-sm text-[var(--text-muted)]">Nenhum turno de caixa aberto agora.</p>
                                )}
                            </div>
                            <div className="flex items-start @2xl:items-center @2xl:justify-end">
                                {onNavigateToOperatorHistory && (
                                    <button
                                        onClick={onNavigateToOperatorHistory}
                                        className="min-h-11 text-[15px] font-medium text-[var(--brand)] hover:underline flex items-center gap-1 u-motion"
                                    >
                                        Ver histórico por operador <ArrowRight size={14} />
                                    </button>
                                )}
                            </div>
                        </div>
                    </Card>
                </section>
            )}

            {/* 2. Por período: números do período e gestão */}
            <section className="border-t border-[var(--border)] pt-6">
                <div className="flex flex-col @3xl:flex-row justify-between items-start @3xl:items-center mb-6 gap-4">
                    <h2 className={h2Cls}>Por período</h2>
                    <div className="flex flex-wrap items-center gap-2">
                        {periodType === 'today' && (
                            <div className="flex items-center gap-1 p-1 rounded-full bg-[var(--surface-2)]" role="tablist" aria-label="Comparar com">
                                {([['previous', 'Dia anterior'], ['weekday', 'Mesmo dia da semana']] as ['previous' | 'weekday', string][]).map(([id, label]) => (
                                    <button
                                        key={id}
                                        role="tab"
                                        aria-selected={compareMode === id}
                                        onClick={() => setCompareMode(id)}
                                        className={`h-8 max-sm:h-11 px-3 rounded-full text-[13px] font-semibold u-press ${compareMode === id ? 'bg-[var(--surface)] text-[var(--text)] shadow-[var(--shadow-sm)]' : 'text-[var(--text-muted)]'}`}
                                    >{label}</button>
                                ))}
                            </div>
                        )}
                        <select
                            className="h-[38px] max-sm:h-11 px-3 rounded-[var(--r-md)] bg-[var(--surface)] shadow-[var(--shadow-sm)] text-[var(--text)] focus:ring-2 focus:ring-[var(--brand)]/40 outline-none transition-all text-[15px] max-sm:text-base"
                            value={periodType}
                            onChange={(e) => setPeriodType(e.target.value as any)}
                        >
                            <option value="today">Hoje</option>
                            <option value="week">Esta semana</option>
                            <option value="month">Este mês</option>
                            <option value="year">Este ano</option>
                            <option value="custom">Últimos X dias</option>
                        </select>
                        {periodType === 'custom' && (
                            <div className="flex items-center gap-2">
                                <Input type="number" className="w-20 !bg-[var(--surface)] shadow-[var(--shadow-sm)]" value={periodDays} onChange={(e) => setPeriodDays(Number(e.target.value) || 0)} min="1" />
                                <span className="text-[15px] text-[var(--text-muted)]">dias</span>
                            </div>
                        )}
                    </div>
                </div>

                <div className="space-y-8">
                    {/* Números do período (o que mais importa: quanto vendeu) */}
                    <div className="grid grid-cols-1 @2xl:grid-cols-3 gap-4">
                        <StatCard title="Total no período" value={`R$ ${formatBRL(periodStats.total)}`} subtitle={<ChangeBadge value={percentChange(periodStats.total, comparisonStats.total)} label={comparisonLabel} />} icon={Receipt} accentColor="var(--brand)" />
                        <StatCard title="Ticket médio" value={`R$ ${formatBRL(periodStats.ticket)}`} subtitle={<ChangeBadge value={percentChange(periodStats.ticket, comparisonStats.ticket)} label={comparisonLabel} />} icon={TrendingUp} accentColor="var(--info)" />
                        <StatCard title="Número de pedidos" value={periodStats.count} subtitle={<ChangeBadge value={percentChange(periodStats.count, comparisonStats.count)} label={comparisonLabel} />} icon={CheckCircle} accentColor="var(--ok)" />
                    </div>

                    {/* Vendas por dia + formas de pagamento */}
                    <div>
                        <h3 className={h3Cls}><Receipt size={18} className="text-[var(--text-muted)]" /> Faturamento</h3>
                        <div className="grid grid-cols-1 @3xl:grid-cols-3 gap-4">
                            <Card className={`${cardCls} @3xl:col-span-2`}>
                                <h4 className={h4Cls}>Evolução das vendas</h4>
                                <div className="h-64">
                                    {salesByDay.length === 0 ? <SemDados /> : (
                                        <ResponsiveContainer width="100%" height="100%">
                                            <LineChart data={salesByDay}>
                                                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--border)" />
                                                <XAxis dataKey="date" tick={{fontSize: 12, fill: 'var(--text-muted)'}} axisLine={false} tickLine={false} />
                                                <YAxis tick={{fontSize: 12, fill: 'var(--text-muted)'}} axisLine={false} tickLine={false} tickFormatter={(v) => `R$${v}`} />
                                                <RechartsTooltip formatter={(value: any) => [`R$ ${formatBRL(Number(value))}`, 'Total']} contentStyle={tooltipStyle} />
                                                {/* Um dia só: sem ponto a linha não aparece. */}
                                                <Line type="monotone" dataKey="total" stroke="var(--brand)" strokeWidth={2.5} dot={salesByDay.length === 1 ? { r: 4, fill: 'var(--brand)' } : false} activeDot={{r: 5}} />
                                            </LineChart>
                                        </ResponsiveContainer>
                                    )}
                                </div>
                            </Card>
                            <Card className={cardCls}>
                                <h4 className={h4Cls}>Formas de pagamento</h4>
                                <div className="h-64">
                                    {paymentMethods.length === 0 ? <SemDados /> : (
                                        <ResponsiveContainer width="100%" height="100%">
                                            <PieChart>
                                                <Pie data={paymentMethods} cx="50%" cy="50%" innerRadius={60} outerRadius={80} paddingAngle={2} stroke="none" dataKey="value">
                                                    {paymentMethods.map((entry, index) => (
                                                        <Cell key={`cell-${index}`} fill={COLORS[index % COLORS.length]} />
                                                    ))}
                                                </Pie>
                                                <RechartsTooltip contentStyle={tooltipStyle} />
                                                <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 13 }} formatter={(v: any) => <span style={{ color: 'var(--text)' }}>{v}</span>} />
                                            </PieChart>
                                        </ResponsiveContainer>
                                    )}
                                </div>
                            </Card>
                        </div>
                    </div>

                    {/* Mais/menos vendidos */}
                    <div>
                        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 mb-3">
                            <h3 className={h3Cls + ' mb-0'}><CheckCircle size={18} className="text-[var(--text-muted)]" /> Produtos</h3>
                            {opcoesRanking.length > 1 && (
                                <div className="flex items-center gap-2 w-full sm:w-auto">
                                    <label htmlFor="ranking-categoria" className="text-[13px] font-medium text-[var(--text-muted)] shrink-0">Categoria</label>
                                    <select
                                        id="ranking-categoria"
                                        value={filtroRanking}
                                        onChange={(e) => setFiltroRanking(e.target.value)}
                                        className="w-full sm:w-auto sm:min-w-[260px] rounded-[var(--r-md)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text)] max-sm:text-base"
                                    >
                                        {opcoesRanking.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                                    </select>
                                </div>
                            )}
                        </div>
                        <div className="grid grid-cols-1 @2xl:grid-cols-2 @6xl:grid-cols-4 gap-4">
                            <Card className={cardCls}>
                                <h4 className={h4Cls}>Top 5 mais vendidos</h4>
                                <div className="space-y-3">
                                    {productStats.top.map((p, i) => (
                                        <div key={i} className="flex justify-between items-center gap-3">
                                            <span className="text-[15px] text-[var(--text)] min-w-0"><span className="text-[var(--text-muted)] num mr-1.5">{i+1}</span>{p.name}</span>
                                            <span className="text-[15px] font-semibold num text-[var(--text)] whitespace-nowrap">{p.qty} un</span>
                                        </div>
                                    ))}
                                    {productStats.top.length === 0 && <SemDados compacto />}
                                </div>
                            </Card>
                            <Card className={cardCls}>
                                <h4 className={h4Cls}>Top 5 menos vendidos</h4>
                                <div className="space-y-3">
                                    {productStats.bottom.map((p, i) => (
                                        <div key={i} className="flex justify-between items-center gap-3">
                                            <span className="text-[15px] text-[var(--text)] min-w-0"><span className="text-[var(--text-muted)] num mr-1.5">{i+1}</span>{p.name}</span>
                                            <span className="text-[15px] font-semibold num text-[var(--text-muted)] whitespace-nowrap">{p.qty} un</span>
                                        </div>
                                    ))}
                                    {productStats.bottom.length === 0 && <SemDados compacto texto={productStats.top.length > 0 ? 'Todos já estão nos mais vendidos' : undefined} />}
                                </div>
                            </Card>
                            <Card className={cardCls}>
                                <h4 className={h4Cls}>Mais cresceram vs. período anterior</h4>
                                <div className="space-y-3">
                                    {productMovers.up.map((m) => (
                                        <div key={m.key} className="flex justify-between items-center gap-3">
                                            <span className="text-[15px] text-[var(--text)] min-w-0">{m.name}</span>
                                            <span className="text-[15px] font-semibold num text-[var(--ok)] whitespace-nowrap">+{m.delta} un <span className="text-[var(--text-muted)] font-normal">({m.previous} → {m.current})</span></span>
                                        </div>
                                    ))}
                                    {productMovers.up.length === 0 && <SemDados compacto />}
                                </div>
                            </Card>
                            <Card className={cardCls}>
                                <h4 className={h4Cls}>Mais caíram vs. período anterior</h4>
                                <div className="space-y-3">
                                    {productMovers.down.map((m) => (
                                        <div key={m.key} className="flex justify-between items-center gap-3">
                                            <span className="text-[15px] text-[var(--text)] min-w-0">{m.name}</span>
                                            <span className="text-[15px] font-semibold num text-[var(--err)] whitespace-nowrap">{m.delta} un <span className="text-[var(--text-muted)] font-normal">({m.previous} → {m.current})</span></span>
                                        </div>
                                    ))}
                                    {productMovers.down.length === 0 && <SemDados compacto />}
                                </div>
                            </Card>
                        </div>
                    </div>

                    {/* Balcão */}
                    <div>
                        <h3 className={h3Cls}><Coffee size={18} className="text-[var(--text-muted)]" /> Balcão</h3>
                        <div className="grid grid-cols-1 @xl:grid-cols-2 gap-4">
                            <StatCard title="Faturamento balcão" value={`R$ ${formatBRL(counterStats.total)}`} icon={Receipt} accentColor="var(--warn)" />
                            <StatCard title="Número de pedidos" value={counterStats.count} icon={Coffee} accentColor="var(--warn)" />
                        </div>
                    </div>

                    {/* CMV / Margem (migration 142) — só aparece se pelo menos 1 produto tem cost_price */}
                    {(() => {
                        const itemsWithCost = sales.flatMap(o =>
                            (o.order_items || []).filter(oi => oi.product?.cost_price != null && oi.status !== 'canceled')
                        );
                        if (itemsWithCost.length === 0) return null;
                        const totalRevenue = itemsWithCost.reduce((s, oi) => s + oi.price_at_time * oi.quantity, 0);
                        const totalCost = itemsWithCost.reduce((s, oi) => s + (oi.product!.cost_price!) * oi.quantity, 0);
                        const margin = calculateMargin(totalRevenue, totalCost);
                        if (!margin) return null;
                        return (
                            <Card className={cardCls}>
                                <h4 className={h4Cls}>Margem de Lucro (CMV)</h4>
                                <p className="text-[13px] text-[var(--text-muted)] mb-3">
                                    Baseado nos {itemsWithCost.length} itens com custo cadastrado neste período.
                                </p>
                                <div className="grid grid-cols-3 gap-4 text-center">
                                    <div>
                                        <p className="text-[13px] text-[var(--text-muted)]">Receita</p>
                                        <p className="text-xl font-black num text-[var(--text)]">R$ {formatBRL(totalRevenue)}</p>
                                    </div>
                                    <div>
                                        <p className="text-[13px] text-[var(--text-muted)]">Custo</p>
                                        <p className="text-xl font-black num text-[var(--warn)]">R$ {formatBRL(totalCost)}</p>
                                    </div>
                                    <div>
                                        <p className="text-[13px] text-[var(--text-muted)]">Margem</p>
                                        <p className={`text-xl font-black num ${margin.marginPct >= 0 ? 'text-[var(--ok)]' : 'text-[var(--err)]'}`}>
                                            {margin.marginPct}%
                                        </p>
                                    </div>
                                </div>
                            </Card>
                        );
                    })()}
                </div>
            </section>

            {/* 3. Detalhamento: hora a hora, ocupação, tempos, avaliações (mesmo filtro de período) */}
            <section className="border-t border-[var(--border)] pt-6">
                <div className="mb-6">
                    <h2 className={h2Cls}>Detalhamento</h2>
                    <p className="text-[13px] text-[var(--text-muted)] mt-1">Mesmo período escolhido acima.</p>
                </div>
                <div className="space-y-8">
                    {/* Mesas e tempos */}
                    <div>
                        <h3 className={h3Cls}><Users size={18} className="text-[var(--text-muted)]" /> Mesas e tempos</h3>
                        <div className="grid grid-cols-1 @2xl:grid-cols-3 gap-4 mb-4">
                            <StatCard title="Ocupações" value={tableOccupations} icon={Users} accentColor="var(--info)" />
                            <StatCard
                                title="Tempo médio de ocupação"
                                value={`${avgTableTime.avg} min`}
                                subtitle={avgTableTime.excluded > 0 ? `Abertura até fechamento · ${avgTableTime.excluded} atípico(s) excluído(s)` : 'Abertura até fechamento'}
                                icon={Clock}
                                accentColor="var(--warn)"
                            />
                            <StatCard
                                title="Tempo médio de atendimento"
                                value={`${avgDeliveryTime.avg} min`}
                                subtitle={avgDeliveryTime.excluded > 0 ? `Criação até entrega · ${avgDeliveryTime.excluded} atípico(s) excluído(s)` : 'Criação até entrega'}
                                icon={Clock}
                                accentColor="var(--info)"
                            />
                        </div>
                        <div className="grid grid-cols-1 @3xl:grid-cols-3 gap-4">
                            <Card className={`${cardCls} @3xl:col-span-2`}>
                                <h4 className={h4Cls}>Ocupação por hora do dia</h4>
                                <div className="h-64">
                                    {tableOccupationsByHour.length === 0 ? <SemDados /> : (
                                        <ResponsiveContainer width="100%" height="100%">
                                            <BarChart data={tableOccupationsByHour}>
                                                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--border)" />
                                                <XAxis dataKey="hour" tick={{fontSize: 12, fill: 'var(--text-muted)'}} axisLine={false} tickLine={false} />
                                                <YAxis allowDecimals={false} tick={{fontSize: 12, fill: 'var(--text-muted)'}} axisLine={false} tickLine={false} />
                                                <RechartsTooltip contentStyle={tooltipStyle} cursor={{ fill: 'var(--surface-2)' }} />
                                                {/* maxBarSize: com 1 ou 2 horas a barra ocupava o cartão inteiro. */}
                                                <Bar dataKey="count" fill="var(--brand)" radius={[4, 4, 0, 0]} maxBarSize={48} />
                                            </BarChart>
                                        </ResponsiveContainer>
                                    )}
                                </div>
                            </Card>

                            {/* Fase 4, Task 13: funil simples do período filtrado. */}
                            <Card className={cardCls}>
                                <h4 className={h4Cls}>Funil de conversão (mesas)</h4>
                                {funnelStats.opened === 0 ? <SemDados compacto texto="Nenhuma mesa aberta no período" /> : (
                                    <div className="grid grid-cols-3 @3xl:grid-cols-1 gap-3 @3xl:gap-4 text-center @3xl:text-left">
                                        <div>
                                            <p className="text-[28px] font-bold tracking-[-0.02em] text-[var(--text)] num">{funnelStats.opened}</p>
                                            <p className="text-[13px] text-[var(--text-muted)] mt-1">Mesas abertas</p>
                                        </div>
                                        <div>
                                            <p className="text-[28px] font-bold tracking-[-0.02em] text-[var(--text)] num">{funnelStats.withOrder}</p>
                                            <p className="text-[13px] text-[var(--text-muted)] mt-1">
                                                Com pedido <span className="block @3xl:inline">({Math.round(funnelStats.withOrder / funnelStats.opened * 100)}%)</span>
                                            </p>
                                        </div>
                                        <div>
                                            <p className="text-[28px] font-bold tracking-[-0.02em] text-[var(--text)] num">{funnelStats.closed}</p>
                                            <p className="text-[13px] text-[var(--text-muted)] mt-1">
                                                Fechadas com pagamento <span className="block @3xl:inline">({Math.round(funnelStats.closed / funnelStats.opened * 100)}%)</span>
                                            </p>
                                        </div>
                                    </div>
                                )}
                            </Card>
                        </div>

                        {/* Fase 4, Task 13: mapa de calor cruzando dia da semana ×
                            hora — mesmo dado do gráfico acima, outro ângulo. Grid CSS
                            simples, intensidade da cor de marca proporcional à contagem.
                            Colunas com teto de largura: antes eram `1fr` + aspect-square
                            e, com poucas horas (loja com pouco movimento), cada célula
                            virava um quadrado do tamanho do cartão. */}
                        <Card className={`${cardCls} mt-4`}>
                            <h4 className={h4Cls}>Ocupação por dia da semana × hora</h4>
                            {occupancyHeatmap.hours.length === 0 ? <SemDados compacto /> : (
                                <div className="overflow-x-auto">
                                    <div className="grid gap-1 w-fit" style={{ gridTemplateColumns: `40px repeat(${occupancyHeatmap.hours.length}, minmax(22px, 44px))` }}>
                                        <div />
                                        {occupancyHeatmap.hours.map(h => (
                                            <div key={h} className="text-[10px] text-center text-[var(--text-muted)] num">{h}h</div>
                                        ))}
                                        {DAY_LABELS.map((label, day) => (
                                            <React.Fragment key={label}>
                                                <div className="text-[12px] font-medium text-[var(--text-muted)] flex items-center">{label}</div>
                                                {occupancyHeatmap.grid[day].map((v, i) => {
                                                    const intensity = occupancyHeatmap.max > 0 ? v / occupancyHeatmap.max : 0;
                                                    return (
                                                        <div
                                                            key={i}
                                                            title={`${label} ${occupancyHeatmap.hours[i]}h: ${v} mesa(s)`}
                                                            className="aspect-square min-w-[22px] max-w-[44px] rounded-sm flex items-center justify-center text-[9px] font-bold"
                                                            style={{
                                                                backgroundColor: v === 0 ? 'var(--surface-2)' : `color-mix(in srgb, var(--brand) ${Math.round(20 + intensity * 80)}%, var(--surface-2))`,
                                                                color: intensity > 0.5 ? '#fff' : 'var(--text-muted)',
                                                            }}
                                                        >
                                                            {v > 0 ? v : ''}
                                                        </div>
                                                    );
                                                })}
                                            </React.Fragment>
                                        ))}
                                    </div>
                                </div>
                            )}
                        </Card>
                    </div>

                    {/* Avaliações */}
                    <div>
                        <h3 className={h3Cls}><Star size={18} className="text-[var(--text-muted)]" /> Avaliações</h3>
                        <div className="grid grid-cols-1 @3xl:grid-cols-3 gap-4 items-start">
                            <StatCard title="Nota média" value={periodRatings.length > 0 ? avgRating.toFixed(1) : '-'} subtitle={`${periodRatings.length} avaliação(ões) no período`} icon={Star} accentColor="var(--warn)" />
                            <Card className={`${cardCls} @3xl:col-span-2`}>
                                <h4 className={h4Cls}>Comentários recentes</h4>
                                <div className="space-y-3 max-h-80 overflow-y-auto">
                                    {periodRatings.filter(r => r.comment).slice(0, 10).map((r) => (
                                        <div key={r.id} className="border-b border-[var(--border)] pb-2 last:border-0">
                                            <div className="flex items-center gap-1 mb-1">
                                                {[1, 2, 3, 4, 5].map((n) => (
                                                    <Star key={n} size={12} className={n <= r.stars ? 'fill-[var(--warn)] text-[var(--warn)]' : 'text-[var(--border)]'} />
                                                ))}
                                            </div>
                                            <p className="text-sm text-[var(--text)]">{r.comment}</p>
                                        </div>
                                    ))}
                                    {periodRatings.filter(r => r.comment).length === 0 && <SemDados compacto texto="Sem comentários no período" />}
                                </div>
                            </Card>
                        </div>
                    </div>
                </div>
            </section>
        </div>
    );
};
