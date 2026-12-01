// Motor de impressão do APARELHO (tablet/celular com o app do Android), 01/12/2026, pedido do dono (Joy Sushi Bar):
// "tablet e celulares imprimem direto na impressora de rede, sem depender do computador do caixa, e nunca o mesmo papel
// duas vezes". É o mesmo motor do app do Windows (desktop/electron/print-engine.js), em TypeScript e sem Node:
//  - só impressoras de REDE (IP, porta 9100); USB continua com o computador;
//  - lê a fila `print_jobs` da loja e RESERVA cada trabalho com o mesmo PATCH condicional do PC
//    (`status=eq.pending` -> `printing`, só segue se voltou 1 linha): dois motores nunca imprimem o mesmo papel;
//  - COMPUTADOR TEM PRIORIDADE (decisão do dono, 01/12): com o motor do PC dando sinal (`print_agent_status`), o aparelho
//    só pega trabalho que ficou pendente por mais de 15 s (PC desligado, travado ou sem alcançar a impressora);
//  - não conectou na impressora (nada saiu): devolve o trabalho à fila e dá folga naquela impressora (1, 2, 4, até 5 min)
//    (um aparelho fora da rede das impressoras nunca "rouba" e perde o papel; nunca rajada na porta 9100);
//  - conectou e falhou ao mandar: erro visível (pode ter saído um pedaço; nunca repete sozinho);
//  - bytes saíram: marca `done` e nunca repete (erro depois de enviar = impresso, igual ao PC).
// Tudo que fala com o mundo entra por `DepsMotor` (testável sem Android: scripts/testes/impressaoDiretaAparelho.test.ts).
import { bytesDoTrabalho } from './escpos';

export const IDADE_MAXIMA_JOB_MS = 30 * 60 * 1000; // igual ao PC: trabalho mais velho nunca sai sozinho
export const ESPERA_PC_MS = 15_000; // PC com sinal: o aparelho só entra depois disto
export const PAUSA_IMPRESSORA_MS = 60_000; // impressora que não conectou: 1ª folga (depois 2, 4, até 5 min, igual ao PC)
export const folgaDaImpressora = (falhas: number) => Math.min(5 * 60_000, PAUSA_IMPRESSORA_MS * 2 ** Math.max(0, falhas - 1));
export const SINAL_PC_MS = 75_000; // o PC renova o sinal a cada 30 s; sem renovar há 75 s = PC fora

export type Impressora = {
  id: string; connection_type: string; ip_address?: string | null; port?: number | null; is_active?: boolean;
  print_mode?: string | null; paper_width_mm?: number | null; bottom_margin?: boolean | null; name?: string;
};
export type Trabalho = { id: string; printer_config_id: string | null; content: string; title?: string; created_at: string };

/** `conectou` false = a conexão nem abriu (nada saiu). Ausente = trata como `enviou` (plugin antigo). */
export type ResultadoTcp = { ok: boolean; enviou: boolean; conectou?: boolean; erro?: string };

export interface DepsMotor {
  /** PostgREST: devolve o JSON da resposta; lança em HTTP != 2xx. `prefer` vira o cabeçalho Prefer. */
  rest: (caminho: string, init?: { method?: string; body?: unknown; prefer?: string }) => Promise<unknown>;
  /** Uma conexão TCP: conecta, manda os bytes, fecha. `enviou` = os bytes saíram (mesmo que depois dê erro). */
  enviarTcp: (o: { ip: string; port: number; bytes: Uint8Array; timeoutMs: number }) => Promise<ResultadoTcp>;
  /** Loja liga "aparelhos podem imprimir" E este aparelho liga "este aparelho imprime". */
  ligado: () => boolean;
  agora?: () => number;
  log?: (msg: string) => void;
}

export type EstadoMotor = {
  ultimoImpresso: { titulo: string; impressora: string; em: number } | null;
  ultimoErro: { impressora: string; erro: string; em: number } | null;
  impressorasDeRede: number;
  pcComSinal: boolean;
};

export function criarMotorAparelho(storeId: string, deps: DepsMotor) {
  const agora = deps.agora ?? (() => Date.now());
  const log = deps.log ?? (() => {});
  let impressoras = new Map<string, Impressora>();
  const vistoEm = new Map<string, number>(); // trabalho -> 1ª vez que ESTE aparelho viu (relógio próprio, sem depender do do servidor)
  const pausadaAte = new Map<string, number>(); // impressora -> não tenta antes disto
  const falhas = new Map<string, number>(); // impressora -> falhas de conexão seguidas
  let sinalPc: { valor: string | null; mudouEm: number } = { valor: null, mudouEm: 0 };
  let rodando = false;
  const estado: EstadoMotor = { ultimoImpresso: null, ultimoErro: null, impressorasDeRede: 0, pcComSinal: false };

  const pcVivo = () => sinalPc.valor !== null && agora() - sinalPc.mudouEm < SINAL_PC_MS;

  async function atualizar(): Promise<void> {
    const lista = await deps.rest(`printer_configs?select=*&store_id=eq.${storeId}&is_active=eq.true&connection_type=eq.network`) as Impressora[];
    impressoras = new Map((Array.isArray(lista) ? lista : []).filter((p) => p.ip_address).map((p) => [p.id, p]));
    estado.impressorasDeRede = impressoras.size;
    // Sinal do motor do PC: compara o valor com o da leitura anterior (relógio deste aparelho), nunca com a hora do servidor.
    try {
      const st = await deps.rest(`print_agent_status?select=last_seen_at&store_id=eq.${storeId}`) as { last_seen_at?: string }[];
      const valor = Array.isArray(st) && st[0]?.last_seen_at ? String(st[0].last_seen_at) : null;
      if (valor !== sinalPc.valor) {
        // 1ª leitura: só conta como vivo se o próprio horário gravado for recente (aproximado; a partir daí vale a mudança).
        const recente = valor ? Math.abs(agora() - Date.parse(valor)) < SINAL_PC_MS : false;
        sinalPc = { valor, mudouEm: sinalPc.valor === null && !recente ? 0 : agora() };
      }
    } catch { /* sem leitura do sinal: mantém o último */ }
    estado.pcComSinal = pcVivo();
  }

  async function reservar(id: string): Promise<boolean> {
    const linhas = await deps.rest(`print_jobs?id=eq.${id}&status=eq.pending`, { method: 'PATCH', body: { status: 'printing' }, prefer: 'return=representation' });
    return Array.isArray(linhas) && linhas.length === 1;
  }

  async function marcar(id: string, campos: Record<string, unknown>, condicao = ''): Promise<boolean> {
    for (let t = 1; t <= 2; t++) {
      try { await deps.rest(`print_jobs?id=eq.${id}${condicao}`, { method: 'PATCH', body: campos }); return true; } catch (e) {
        log(`WARN não gravei o resultado do trabalho (tentativa ${t}): ${(e as Error).message}`);
      }
    }
    return false; // fica "imprimindo": ninguém reimprime sozinho (mesma regra do PC)
  }

  /** Um ciclo: lê a fila e imprime o que é deste aparelho imprimir. Devolve quantos papéis saíram. */
  async function ciclo(): Promise<number> {
    if (rodando || !deps.ligado()) return 0;
    rodando = true;
    let saiu = 0;
    try {
      if (impressoras.size === 0) await atualizar();
      if (impressoras.size === 0) return 0;
      const ids = [...impressoras.keys()].join(',');
      const limite = new Date(agora() - IDADE_MAXIMA_JOB_MS).toISOString();
      const jobs = await deps.rest(`print_jobs?select=id,printer_config_id,content,title,created_at&store_id=eq.${storeId}&status=eq.pending&printer_config_id=in.(${ids})&created_at=gte.${limite}&order=created_at.asc&limit=20`) as Trabalho[];
      const vivos = new Set<string>();
      for (const job of Array.isArray(jobs) ? jobs : []) {
        vivos.add(job.id);
        if (!deps.ligado()) break;
        const imp = job.printer_config_id ? impressoras.get(job.printer_config_id) : undefined;
        if (!imp || typeof job.content !== 'string' || job.content.startsWith('@@PDF@@')) continue; // PDF só no Windows
        if (!vistoEm.has(job.id)) vistoEm.set(job.id, agora());
        if (pcVivo() && agora() - vistoEm.get(job.id)! < ESPERA_PC_MS) continue; // computador primeiro
        if ((pausadaAte.get(imp.id) ?? 0) > agora()) continue;
        if (!(await reservar(job.id))) { vistoEm.delete(job.id); continue; } // outro aparelho/PC pegou
        const r = await deps.enviarTcp({ ip: String(imp.ip_address), port: imp.port || 9100, bytes: bytesDoTrabalho(imp, job.content), timeoutMs: 5000 })
          .catch((e: unknown): ResultadoTcp => ({ ok: false, enviou: false, conectou: false, erro: (e as Error)?.message || String(e) }));
        const naoConectou = !r.ok && !r.enviou && r.conectou === false;
        if (!naoConectou && !r.ok && !r.enviou) {
          // Conectou mas falhou ao mandar: pode ter saído um pedaço. Nunca repete sozinho: erro visível, reenviável.
          await marcar(job.id, { status: 'error', error_message: r.erro || 'Falha ao enviar à impressora' });
          vistoEm.delete(job.id);
          estado.ultimoErro = { impressora: imp.name || imp.ip_address || '', erro: r.erro || 'falha ao enviar', em: agora() };
        } else if (!naoConectou) {
          await marcar(job.id, { status: 'done', printed_at: new Date(agora()).toISOString() });
          vistoEm.delete(job.id);
          estado.ultimoImpresso = { titulo: job.title || '', impressora: imp.name || imp.ip_address || '', em: agora() };
          falhas.delete(imp.id);
          saiu++;
        } else {
          // Nada saiu: devolve para quem alcança a impressora (PC ou outro aparelho) e dá um tempo nesta impressora.
          await marcar(job.id, { status: 'pending' }, '&status=eq.printing');
          const n = (falhas.get(imp.id) ?? 0) + 1;
          falhas.set(imp.id, n);
          pausadaAte.set(imp.id, agora() + folgaDaImpressora(n));
          estado.ultimoErro = { impressora: imp.name || imp.ip_address || '', erro: r.erro || 'sem conexão', em: agora() };
          log(`WARN não alcancei ${imp.ip_address}:${imp.port || 9100} (${r.erro || 'sem conexão'}) — devolvido à fila`);
        }
      }
      for (const id of vistoEm.keys()) if (!vivos.has(id)) vistoEm.delete(id);
    } catch (e) {
      log(`WARN ciclo de impressão do aparelho: ${(e as Error).message}`);
    } finally {
      rodando = false;
    }
    return saiu;
  }

  return { ciclo, atualizar, estado, pcVivo };
}
