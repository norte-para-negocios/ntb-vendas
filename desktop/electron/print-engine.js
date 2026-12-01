// Motor de impressão embutido no app desktop.
//
// POR QUE ISSO EXISTE (pedido direto do dono, 2026-09-12: "a questão da
// impressora ligada já no app, preciso disso funcionando"): até aqui,
// imprimir em impressora de REDE (IP) ou USB exigia um segundo programa
// rodando no PC da loja (`print-agent/`, fora do Next.js) — porque o
// NAVEGADOR não consegue abrir socket cru nem chamar o spooler do sistema.
// Mas o app desktop é Electron: o processo principal é Node completo e faz
// exatamente as mesmas duas coisas. O programa separado era redundante aqui.
//
// Resultado prático: quem usa o app desktop não instala mais nada. Abriu o
// app e logou numa loja, a impressão de rede/USB daquela loja já funciona —
// e para junto com o app, sem processo órfão. O `print-agent/` continua
// existindo só pra quem opera o sistema pelo navegador.
//
// Mesmas escolhas técnicas do agente original, pelos mesmos motivos:
//   - rede: socket TCP puro na porta 9100 (RAW/JetDirect), sem dependência;
//   - USB: `Out-Printer` do PowerShell (Windows) / `lp` (Mac/Linux), nunca um
//     módulo nativo tipo `node-printer`, que exigiria compilar binding e
//     quebraria o build do instalador.
// Acesso ao banco por REST puro (fetch global do Node) em vez de
// @supabase/supabase-js: são 4 tabelas com RLS `allow_all_anon` (ver
// AGENTS.md) e nenhuma chamada precisa de sessão — não vale uma dependência
// nova no bundle do app por isso.

const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { PORTA: PORTA_RAW, alvosDaVarredura, ipsDasPortas, resultadoDaVarredura, resumoDaFila } = require('./varredura-rede');
const dns = require('dns').promises;
const { execFile } = require('child_process');

const POLL_INTERVAL_MS = 3000;
const HEARTBEAT_INTERVAL_MS = 30000;
const DISCOVER_INTERVAL_MS = 60000;
// Pedido antigo não pode sair. Achado na revisão independente (2026-09-13):
// a fila é do SERVIDOR e continua enchendo com o app fechado (o PDV no
// navegador e os outros terminais seguem enfileirando). Sem corte de idade,
// abrir o app de manhã cuspiria na cozinha o lote inteiro da noite anterior.
// Job mais velho que isso é descartado como obsoleto, nunca impresso.
const IDADE_MAXIMA_JOB_MS = 30 * 60 * 1000;

let timers = [];
let currentStoreId = null;
let log = () => {};
let cfg = { baseUrl: '', anonKey: '' };
// Incrementado a cada start()/stop(). Um ciclo de impressão que já estava em
// VOO quando a loja mudou (logout, "Trocar de Loja") compara sua geração com
// esta antes de cada passo e desiste — senão ele continuaria imprimindo e
// escrevendo em nome da loja anterior, e ainda poderia rodar em paralelo com
// o ciclo da loja nova (duas impressões simultâneas derrubam as duas no
// Windows, ver o comentário do tick).
let geracao = 0;
// Impressoras que ESTA máquina publicou na última varredura. Usado pra nunca
// apagar de `discovered_printers` uma impressora de OUTRO computador da mesma
// loja (o caixa e a cozinha têm impressoras USB diferentes).
let publicadasPorEstaMaquina = new Set();
// Impressoras instaladas NESTE computador (última varredura, mesmo sem internet).
let nomesLocais = [];
// Hora em que o motor ligou (30/09): nos primeiros segundos a lista de impressoras do
// Windows ainda não carregou, e um job USB ia direto pelo nome cadastrado — falhou com
// "Impressora invalida: IMPBAR" no PC que acabava de reabrir após atualizar.
let inicioMotor = Date.now();

// Teto de tempo em TODA chamada ao servidor: sem ele, um request pendurado (Wi-Fi do salão engasgando) segurava o
// `tickRunning` para sempre e a fila de impressão inteira parava até reiniciar o app (Sertão, 04/10 18:06).
const REST_TIMEOUT_MS = 15000;
async function rest(pathAndQuery, init = {}) {
  const res = await fetch(`${cfg.baseUrl}/rest/v1/${pathAndQuery}`, {
    signal: AbortSignal.timeout(REST_TIMEOUT_MS),
    ...init,
    headers: {
      apikey: cfg.anonKey,
      Authorization: `Bearer ${cfg.anonKey}`,
      'Content-Type': 'application/json',
      ...(init.headers || {}),
    },
  });
  // `fetch` NÃO lança em 4xx/5xx. Sem esta checagem, uma chave expirada ou um
  // erro de schema do PostgREST devolvia um objeto de erro que simplesmente
  // não era array — a fila ficava vazia PRA SEMPRE, em silêncio, enquanto o
  // heartbeat seguia dizendo "conectado" (achado da revisão independente).
  if (!res.ok) {
    const corpo = await res.text().catch(() => '');
    throw new Error(`HTTP ${res.status} em ${pathAndQuery.split('?')[0]} ${corpo.slice(0, 200)}`);
  }
  return res;
}

function printViaNetwork(ip, port, content, raw, paperWidthMm) {
  return new Promise((resolve, reject) => {
    const socket = new net.Socket();
    // Depois que os bytes saíram, o papel JÁ ESTÁ SAINDO — um erro de socket
    // a partir daí (impressora térmica barata que corta a conexão em vez de
    // fechar direito é comum) não pode virar "falhou" e disparar
    // reimpressão, senão o pedido sai duas vezes. Achado da revisão
    // independente. Antes disso, qualquer erro rejeitava.
    let jaEscreveu = false;
    // `semConexao` (01/12/2026): a conexão nem abriu (timeout, recusada, sem rota). Só nesse caso o trabalho pode voltar
    // para a fila e outro computador/tablet imprimir. Conectou e falhou ao mandar = pode ter saído pedaço: vira erro.
    let conectou = false;
    const timeout = setTimeout(() => {
      socket.destroy();
      // Os bytes já saíram e só o "fechar" demorou: é impresso. Repetir aqui imprimia o papel 2x (01/12/2026).
      if (jaEscreveu) { log(`WARN ${ip}:${port} demorou a fechar depois de receber o texto — tratando como impresso`); resolve(); return; }
      const e = new Error(`Timeout conectando em ${ip}:${port}`);
      e.podeRepetir = true; // nada foi impresso ainda — repetir é seguro
      e.semConexao = !conectou;
      reject(e);
    }, 5000);
    socket.connect(port, ip, () => {
      conectou = true;
      socket.write(raw ? toEscPos(content, paperWidthMm) : Buffer.from(content, 'utf8'), (err) => {
        if (err) {
          clearTimeout(timeout);
          socket.destroy();
          err.podeRepetir = true;
          reject(err);
          return;
        }
        jaEscreveu = true;
        socket.end();
      });
    });
    socket.on('close', () => { clearTimeout(timeout); resolve(); });
    socket.on('error', (err) => {
      clearTimeout(timeout);
      if (jaEscreveu) {
        log(`WARN erro no socket DEPOIS de mandar o texto (${err.message}) — tratando como impresso, pra não sair duas vezes`);
        resolve();
        return;
      }
      err.podeRepetir = true;
      err.semConexao = !conectou;
      reject(err);
    });
  });
}

// Máquina sem rota para a impressora (Joy, 01/12/2026: NTBPC02 em outra rede ganhava a reserva e o pedido virava erro):
// devolve o trabalho e dá uma folga crescente naquela impressora — 1, 2, 4 min, no máximo 5 — até conseguir imprimir de
// novo. Uma tentativa por folga: nunca rajada na porta 9100.
function folgaDaImpressora(falhasSeguidas) {
  return Math.min(5 * 60000, 60000 * Math.pow(2, Math.max(0, falhasSeguidas - 1)));
}

// Achado ao vivo, loja Sertão (2026-09-15) — "tudo mais imprime normal
// nessa impressora, só o nosso sistema sai deitado": `Out-Printer` (usado
// até aqui) não dá NENHUM controle de orientação — ele delega inteiramente
// pro objeto .NET `PrintDocument` interno do cmdlet, cujo comportamento de
// orientação/tamanho de página é opaco e, na prática, se mostrou diferente
// do que qualquer outro programa manda pra essa mesma impressora física.
// Troca por um script .ps1 que usa `System.Drawing.Printing.PrintDocument`
// diretamente e FIXA `Landscape = $false` de forma explícita (em vez de
// deixar o cmdlet decidir sozinho) — dá controle de verdade sobre a
// orientação em vez de confiar em comportamento implícito.
const PS_PRINT_SCRIPT = `
param(
  [Parameter(Mandatory=$true)][string]$PrinterName,
  [Parameter(Mandatory=$true)][string]$FilePath,
  [int]$Columns = 48
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$lines = Get-Content -Encoding UTF8 -Path $FilePath
$doc = New-Object System.Drawing.Printing.PrintDocument
$doc.PrinterSettings.PrinterName = $PrinterName
if (-not $doc.PrinterSettings.IsValid) { throw "Impressora invalida: $PrinterName" }
$doc.DefaultPageSettings.Landscape = $false
# Margem padrao do .NET e' 1 polegada de cada lado -- numa impressora de
# 80mm (~3.15 polegadas) isso sozinho consome quase toda a largura util,
# cortando o texto no mesmo lugar sempre, independente do tamanho de papel
# escolhido no app (achado ao vivo, loja Sertao, 2026-09-15). Zera pra
# aproveitar a largura real do rolo -- o driver clampa sozinho pro minimo
# de hardware se 0 nao for suportado.
$doc.DefaultPageSettings.Margins = New-Object System.Drawing.Printing.Margins(0, 0, 0, 0)
$script:font = $null
$script:lineIndex = 0
$doc.add_PrintPage({
  param($sender, $e)
  if ($script:font -eq $null) {
    # Fonte calculada pra caber $Columns colunas na largura util REAL do papel (unidade da
    # pagina = 1/100 pol.; Consolas tem 0,5498 em de largura por caractere; 4% de folga pro
    # espacamento interno do GDI+). Antes a fonte era fixa (9 pt) e so cabiam ~40 colunas: o que
    # passava disso saia CORTADO na direita (foto do Sertao, 2026-09-29).
    $tam = ($e.MarginBounds.Width * 0.96 * 72) / (100 * 0.5498 * $Columns)
    $tam = [Math]::Max(6, [Math]::Min(14, $tam))
    $script:font = New-Object System.Drawing.Font('Consolas', [single]$tam)
  }
  $font = $script:font
  $lineHeight = $font.GetHeight($e.Graphics)
  $y = $e.MarginBounds.Top
  while ($script:lineIndex -lt $lines.Count -and ($y + $lineHeight) -le $e.MarginBounds.Bottom) {
    $texto = $lines[$script:lineIndex]
    # Alinhado a esquerda: o proprio texto ja vem diagramado em colunas (centralizado,
    # valores a direita, separadores) por lib/print.ts -- centralizar cada linha aqui
    # bagunçava esse layout (2026-09-29, pedido do dono).
    $x = $e.MarginBounds.Left
    $e.Graphics.DrawString($texto, $font, [System.Drawing.Brushes]::Black, [float]$x, [float]$y)
    $y += $lineHeight
    $script:lineIndex++
  }
  $e.HasMorePages = $script:lineIndex -lt $lines.Count
})
$doc.Print()
`;

// Modo 'raw': manda os bytes ESC/POS direto pro spooler (datatype RAW), sem
// passar pelo driver GDI -- a impressora térmica usa a fonte e a largura
// dela mesma. Resolve drivers que escalam/cortam o texto (loja Sertao,
// 2026-09-24: a impressora da pizzaria saia com fonte gigante e cortada).
const PS_RAW_SCRIPT = `
param(
  [Parameter(Mandatory=$true)][string]$PrinterName,
  [Parameter(Mandatory=$true)][string]$FilePath
)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class NtbRawPrinter {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Ansi)]
  public class DOCINFOA {
    [MarshalAs(UnmanagedType.LPStr)] public string pDocName;
    [MarshalAs(UnmanagedType.LPStr)] public string pOutputFile;
    [MarshalAs(UnmanagedType.LPStr)] public string pDataType;
  }
  [DllImport("winspool.Drv", EntryPoint = "OpenPrinterA", SetLastError = true, CharSet = CharSet.Ansi, ExactSpelling = true)]
  public static extern bool OpenPrinter(string szPrinter, out IntPtr hPrinter, IntPtr pd);
  [DllImport("winspool.Drv", EntryPoint = "ClosePrinter", SetLastError = true, ExactSpelling = true)]
  public static extern bool ClosePrinter(IntPtr hPrinter);
  [DllImport("winspool.Drv", EntryPoint = "StartDocPrinterA", SetLastError = true, CharSet = CharSet.Ansi, ExactSpelling = true)]
  public static extern bool StartDocPrinter(IntPtr hPrinter, int level, [In, MarshalAs(UnmanagedType.LPStruct)] DOCINFOA di);
  [DllImport("winspool.Drv", EntryPoint = "EndDocPrinter", SetLastError = true, ExactSpelling = true)]
  public static extern bool EndDocPrinter(IntPtr hPrinter);
  [DllImport("winspool.Drv", EntryPoint = "StartPagePrinter", SetLastError = true, ExactSpelling = true)]
  public static extern bool StartPagePrinter(IntPtr hPrinter);
  [DllImport("winspool.Drv", EntryPoint = "EndPagePrinter", SetLastError = true, ExactSpelling = true)]
  public static extern bool EndPagePrinter(IntPtr hPrinter);
  [DllImport("winspool.Drv", EntryPoint = "WritePrinter", SetLastError = true, ExactSpelling = true)]
  public static extern bool WritePrinter(IntPtr hPrinter, IntPtr pBytes, int dwCount, out int dwWritten);
  public static void Send(string printerName, byte[] bytes) {
    IntPtr h;
    if (!OpenPrinter(printerName, out h, IntPtr.Zero)) throw new Exception("Nao abriu a impressora: " + printerName);
    try {
      DOCINFOA di = new DOCINFOA();
      di.pDocName = "NTB Vendas";
      di.pDataType = "RAW";
      if (!StartDocPrinter(h, 1, di)) throw new Exception("StartDocPrinter falhou");
      try {
        if (!StartPagePrinter(h)) throw new Exception("StartPagePrinter falhou");
        IntPtr p = Marshal.AllocCoTaskMem(bytes.Length);
        try {
          Marshal.Copy(bytes, 0, p, bytes.Length);
          int w;
          if (!WritePrinter(h, p, bytes.Length, out w) || w != bytes.Length) throw new Exception("WritePrinter falhou");
        } finally { Marshal.FreeCoTaskMem(p); }
        EndPagePrinter(h);
      } finally { EndDocPrinter(h); }
    } finally { ClosePrinter(h); }
  }
}
'@
$bytes = [System.IO.File]::ReadAllBytes($FilePath)
[NtbRawPrinter]::Send($PrinterName, $bytes)
`;

const CP850 = { 'á':0xA0,'é':0x82,'í':0xA1,'ó':0xA2,'ú':0xA3,'à':0x85,'è':0x8A,'ã':0xC6,'õ':0xE4,'â':0x83,'ê':0x88,'ô':0x93,'ç':0x87,'ü':0x81,
  'Á':0xB5,'É':0x90,'Í':0xD6,'Ó':0xE0,'Ú':0xE9,'À':0xB7,'Ã':0xC7,'Õ':0xE5,'Â':0xB6,'Ê':0xD2,'Ô':0xE2,'Ç':0x80,'º':0xA7,'ª':0xA6,'°':0xF8 };

// init, CP850, alinhado à esquerda (o texto já vem diagramado em colunas por lib/print.ts — centralizar cada
// linha aqui bagunçava o pedido) e negrito. Pedido estreito (linhas com até metade das colunas do papel, ver
// colunasDaComanda) sai em LETRA DUPLA — pedido da cozinha do Sertão (29/09: "fonte pequena").
// Mesmos prefixos de lib/tamanhoLetra.ts (PREFIXOS_TAMANHO): Pequeno, Médio, Grande.
const TAMANHOS_ESC = ['\x1d!\x00', '\x1d!\x01', '\x1bM\x01\x1d!\x11'];
// QR Code nativo (01/12/2026): linha `@@QR@@<url>` do conteúdo (o servidor monta o cupom fiscal) vira GS ( k modelo 2,
// centralizado, módulo 5, correção M; os bytes 00 nascem aqui, nunca no texto. Igual ao lib/impressaoDireta/escpos.ts
// (`qrEscPos`), testado byte a byte em scripts/testes/qrEscPos.test.ts.
const MARCADOR_QR = '@@QR@@';
function qrEscPos(url) {
  const dados = Array.from(String(url), (ch) => { const c = ch.codePointAt(0); return c < 128 ? c : 0x3F; });
  const n = dados.length + 3;
  return [
    0x1B, 0x61, 0x01,
    0x1D, 0x28, 0x6B, 0x04, 0x00, 0x31, 0x41, 0x32, 0x00,
    0x1D, 0x28, 0x6B, 0x03, 0x00, 0x31, 0x43, 0x05,
    0x1D, 0x28, 0x6B, 0x03, 0x00, 0x31, 0x45, 0x31,
    0x1D, 0x28, 0x6B, n & 0xFF, (n >> 8) & 0xFF, 0x31, 0x50, 0x30, ...dados,
    0x1D, 0x28, 0x6B, 0x03, 0x00, 0x31, 0x51, 0x30,
    0x0A, 0x1B, 0x61, 0x00,
  ];
}
function toEscPos(content, paperWidthMm) {
  const texto = String(content).replace(/[\u2013\u2014]/g, '-').replace(/\u2026/g, '...').replace(/\r/g, '');
  const maior = texto.split('\n').filter((l) => !l.startsWith(MARCADOR_QR)).reduce((m, l) => Math.max(m, l.length), 0);
  // Pedido com tamanho de letra escolhido pela loja (lib/tamanhoLetra.ts, 01/12/2026): o texto já começa com o comando
  // ESC/POS do tamanho, então não liga a letra dupla automática.
  const comTamanho = TAMANHOS_ESC.some((p) => texto.startsWith(p));
  const letraDupla = !comTamanho && maior > 0 && maior <= colunasDoPapel(paperWidthMm) / 2;
  const out = [0x1B, 0x40, 0x1B, 0x74, 0x02, 0x1B, 0x61, 0x00, 0x1B, 0x45, 0x01];
  if (letraDupla) out.push(0x1D, 0x21, 0x11);
  let depoisDoQr = false;
  texto.split('\n').forEach((linha, i) => {
    if (i > 0 && !depoisDoQr) out.push(0x0A); // o QR já termina com LF
    depoisDoQr = linha.startsWith(MARCADOR_QR);
    if (depoisDoQr) { out.push(...qrEscPos(linha.slice(MARCADOR_QR.length))); return; }
    for (const ch of linha) {
      const c = ch.codePointAt(0);
      if (c < 128) out.push(c);
      else out.push(CP850[ch] !== undefined ? CP850[ch] : 0x3F);
    }
  });
  out.push(0x0A, 0x0A, 0x0A, 0x0A, 0x1D, 0x56, 0x42, 0x00); // avanca e corta
  return Buffer.from(out);
}

function printViaUsbRaw(printerName, content, paperWidthMm) {
  return new Promise((resolve, reject) => {
    if (process.platform !== 'win32') { reject(new Error('Modo direto (ESC/POS) só existe no Windows.')); return; }
    const stamp = Date.now();
    const binFile = path.join(os.tmpdir(), `ntb-raw-${stamp}.bin`);
    const scriptFile = path.join(os.tmpdir(), `ntb-raw-${stamp}.ps1`);
    fs.writeFileSync(binFile, toEscPos(content, paperWidthMm));
    fs.writeFileSync(scriptFile, PS_RAW_SCRIPT, 'utf8');
    execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptFile, '-PrinterName', printerName, '-FilePath', binFile], { timeout: 30000 }, (err) => {
      try { fs.unlinkSync(binFile); } catch { /* ignore */ }
      try { fs.unlinkSync(scriptFile); } catch { /* ignore */ }
      if (err) reject(err); else resolve();
    });
  });
}

// Mesma regra de lib/print.ts (colunasDoPapel): 58 mm = 32 colunas, 80 mm = 48.
function colunasDoPapel(mm) { return mm === 58 || mm === 48 ? 32 : 48; }

function printViaUsb(printerName, content, colunas = 48) {
  // Colunas reais do conteúdo (o pedido é diagramado em menos colunas que a conta => fonte maior).
  const maior = String(content).split('\n').reduce((m, l) => Math.max(m, l.replace(/\r$/, '').length), 0);
  if (maior >= 16 && maior < colunas) colunas = maior;
  return new Promise((resolve, reject) => {
    const stamp = Date.now();
    const tmpFile = path.join(os.tmpdir(), `ntb-print-${stamp}.txt`);
    fs.writeFileSync(tmpFile, content, 'utf8');
    const cleanup = (extra) => {
      try { fs.unlinkSync(tmpFile); } catch { /* ignore */ }
      if (extra) { try { fs.unlinkSync(extra); } catch { /* ignore */ } }
    };

    if (process.platform === 'win32') {
      const scriptFile = path.join(os.tmpdir(), `ntb-print-${stamp}.ps1`);
      fs.writeFileSync(scriptFile, PS_PRINT_SCRIPT, 'utf8');
      // Parâmetros vão por argv (-PrinterName/-FilePath), nunca interpolados
      // dentro do texto do script — não precisa (nem arrisca) escapar aspas.
      execFile(
        'powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptFile, '-PrinterName', printerName, '-FilePath', tmpFile, '-Columns', String(colunas)],
        { timeout: 30000 },
        (err) => {
          cleanup(scriptFile);
          if (err) reject(err); else resolve();
        }
      );
    } else {
      execFile('lp', ['-d', printerName, tmpFile], (err) => {
        cleanup();
        if (err) reject(err); else resolve();
      });
    }
  });
}

function runCommand(file, args) {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: 30000 }, (err, stdout) => resolve(err ? null : stdout));
  });
}

// Detecta as impressoras instaladas NESTA máquina e publica a lista, pra a
// aba Impressão do painel oferecer seleção em vez de campo de texto livre.
// Achado real que justifica isso (Sertão, 2026-09-12): a loja tinha uma
// impressora USB cadastrada como "dscfwdefr3" — nome digitado à mão que não
// batia com nenhuma impressora instalada, então nunca imprimiria.
async function detectLocalPrinters() {
  if (process.platform === 'win32') {
    const [psOut, wmicOut] = await Promise.all([
      runCommand('powershell.exe', ['-NoProfile', '-Command', 'Get-Printer | Select-Object -ExpandProperty Name']),
      runCommand('wmic.exe', ['printer', 'get', 'name']),
    ]);
    if (psOut === null && wmicOut === null) return null;
    const names = new Set();
    (psOut || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).forEach((n) => names.add(n));
    (wmicOut || '').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && l.toLowerCase() !== 'name').forEach((n) => names.add(n));
    return Array.from(names);
  }
  const stdout = await runCommand('lpstat', ['-p']);
  if (stdout === null) return null;
  return stdout.split(/\r?\n/).map((l) => (l.match(/^printer\s+(\S+)/) || [])[1]).filter(Boolean);
}

async function syncDiscoveredPrinters(storeId) {
  const names = await detectLocalPrinters();
  // null = o comando falhou nesta máquina; nunca apaga a lista já conhecida
  // por causa disso, só desiste desta rodada.
  if (names === null) return;
  nomesLocais = names;
  if (names.length > 0) {
    await rest('discovered_printers?on_conflict=store_id,name', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates' },
      body: JSON.stringify(names.map((name) => ({ store_id: storeId, name, machine: os.hostname(), updated_at: new Date().toISOString() }))),
    });
  }
  // Só apaga o que ESTA máquina publicou antes e não tem mais (impressora
  // desinstalada/desconectada aqui). Achado da revisão independente: a versão
  // anterior apagava tudo que não estivesse na lista local — com dois PCs na
  // mesma loja, cada um apagava as impressoras do outro a cada 60s, e um PC
  // sem impressora nenhuma limpava a lista inteira da loja.
  const sumiram = [...publicadasPorEstaMaquina].filter((n) => !names.includes(n));
  publicadasPorEstaMaquina = new Set(names);
  for (const nome of sumiram) {
    await rest(`discovered_printers?store_id=eq.${storeId}&name=eq.${encodeURIComponent(nome)}`, { method: 'DELETE' })
      .catch((e) => log(`WARN nao consegui remover a impressora sumida "${nome}": ${e.message}`));
  }
}

let redePublicadaPorEstaMaquina = new Set();
// IPs das impressoras de rede cadastradas na loja: como as instaladas no Windows, nunca entram na varredura.
let ipsConfigurados = new Set();

// Fila do Windows desta máquina, gravada no servidor para ser vista sem acesso ao computador. Só lê; não mexe na fila.
const PS_FILA = "$l=@(); foreach($p in Get-Printer){ foreach($j in @(Get-PrintJob -PrinterName $p.Name -ErrorAction SilentlyContinue)){ $l+=[pscustomobject]@{impressora=$p.Name;documento=$j.DocumentName;estado=[string]$j.JobStatus;bytes=$j.Size;enviado=$j.SubmittedTime.ToUniversalTime().ToString('o')} } }; if($l.Count){ ConvertTo-Json -InputObject @($l) -Compress } else { '[]' }";
let filaAvisadaEm = 0;

async function informarFilaWindows(storeId) {
  if (process.platform !== 'win32') return;
  const resumo = resumoDaFila(await runCommand('powershell.exe', ['-NoProfile', '-Command', PS_FILA]));
  if (!resumo) return;
  if (resumo.mais_antigo_s >= 60 && Date.now() - filaAvisadaEm > 300000) {
    filaAvisadaEm = Date.now();
    log(`WARN fila do Windows: ${resumo.total} trabalho(s), o mais antigo há ${resumo.mais_antigo_s} s: ${resumo.trabalhos.map((t) => `${t.impressora}/${t.estado}`).join(', ')}`);
  }
  await rest(`app_instances?store_id=eq.${storeId}&machine=eq.${encodeURIComponent(os.hostname())}`, {
    method: 'PATCH',
    body: JSON.stringify({ fila_windows: resumo, fila_windows_em: new Date().toISOString() }),
  });
}

function sub24DasInterfaces() {
  const bases = new Set();
  for (const lista of Object.values(os.networkInterfaces())) {
    for (const i of lista || []) {
      if (i.family !== 'IPv4' || i.internal) continue;
      const p = i.address.split('.');
      if (p[0] === '169') continue;
      bases.add(`${p[0]}.${p[1]}.${p[2]}`);
    }
  }
  return [...bases];
}

function portaAberta(ip, porta, timeoutMs) {
  return new Promise((resolve) => {
    const sock = new net.Socket();
    let feito = false;
    const fim = (ok) => { if (feito) return; feito = true; sock.destroy(); resolve(ok); };
    sock.setTimeout(timeoutMs);
    sock.once('connect', () => fim(true));
    sock.once('timeout', () => fim(false));
    sock.once('error', () => fim(false));
    sock.connect(porta, ip);
  });
}

// Varre cada /24 desta máquina procurando a porta 9100 (RAW/ESC-POS) aberta.
async function impressorasJaConhecidas() {
  if (process.platform !== 'win32') return new Set();
  const saida = await runCommand('powershell.exe', ['-NoProfile', '-Command', 'Get-PrinterPort | Where-Object { $_.PrinterHostAddress } | Select-Object -ExpandProperty PrinterHostAddress']);
  return saida === null ? null : ipsDasPortas(saida);
}

async function detectNetworkPrinters() {
  const meus = new Set(Object.values(os.networkInterfaces()).flat().filter(Boolean).map((i) => i.address));
  const reservados = await impressorasJaConhecidas();
  // Sem saber quais estão instaladas, não arrisca conectar nelas: desiste desta rodada.
  if (reservados === null) return null;
  for (const ip of ipsConfigurados) reservados.add(ip);
  const alvos = alvosDaVarredura(sub24DasInterfaces(), meus, reservados);
  const achados = [];
  let idx = 0;
  const worker = async () => {
    while (idx < alvos.length) {
      const ip = alvos[idx++];
      if (await portaAberta(ip, PORTA_RAW, 1000)) achados.push(ip);
    }
  };
  await Promise.all(Array.from({ length: 16 }, worker));
  const lista = resultadoDaVarredura(achados, reservados);
  const rotulos = {};
  await Promise.all(lista.map(async (nome) => {
    const ip = nome.split(':')[0];
    try {
      const hosts = await Promise.race([dns.reverse(ip), new Promise((_, rej) => setTimeout(() => rej(new Error('t')), 1500))]);
      if (hosts && hosts[0]) rotulos[nome] = hosts[0].split('.')[0];
    } catch (_) { /* sem nome: fica só o IP */ }
  }));
  detectNetworkPrinters.ultimosRotulos = rotulos;
  return lista;
}

async function syncNetworkPrinters(storeId) {
  const nomes = await detectNetworkPrinters();
  if (nomes === null) { log('WARN varredura de rede pulada: não consegui ler as impressoras instaladas'); return; }
  if (nomes.length > 0) {
    await rest('discovered_printers?on_conflict=store_id,name', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates' },
      body: JSON.stringify(nomes.map((name) => ({ store_id: storeId, name, kind: 'network', label: detectNetworkPrinters.ultimosRotulos?.[name] || '', machine: os.hostname(), updated_at: new Date().toISOString() }))),
    });
  }
  const sumiram = [...redePublicadaPorEstaMaquina].filter((n) => !nomes.includes(n));
  redePublicadaPorEstaMaquina = new Set(nomes);
  for (const nome of sumiram) {
    await rest(`discovered_printers?store_id=eq.${storeId}&name=eq.${encodeURIComponent(nome)}&kind=eq.network`, { method: 'DELETE' })
      .catch((e) => log(`WARN nao consegui remover a impressora de rede sumida "${nome}": ${e.message}`));
  }
  log(`INFO varredura de rede: ${nomes.length} impressora(s) com a porta 9100 aberta`);
}

async function sendHeartbeat(storeId, printersLoaded) {
  // O painel usa isto pra dizer "agente conectado / offline há X min" — sem
  // heartbeat ninguém consegue saber, de fora, se a impressão automática
  // está de pé (ver PrinterSettingsView.tsx).
  try {
    await rest('print_agent_status?on_conflict=store_id', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates' },
      body: JSON.stringify({
        store_id: storeId,
        last_seen_at: new Date().toISOString(),
        printers_loaded: printersLoaded,
        updated_at: new Date().toISOString(),
      }),
    });
  } catch (e) {
    log(`WARN heartbeat falhou (ignorado): ${e.message}`);
  }
  // Versão do app desta máquina (tabela app_instances): permite enxergar, de fora, quem está
  // desatualizado. Falha aqui nunca afeta a impressão.
  try {
    const { app } = require('electron');
    await rest('app_instances?on_conflict=store_id,machine', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates' },
      body: JSON.stringify({
        store_id: storeId,
        machine: os.hostname(),
        platform: process.platform === 'win32' ? 'windows' : process.platform,
        app_version: app.getVersion(),
        last_seen_at: new Date().toISOString(),
      }),
    });
  } catch (e) {
    log(`WARN informe de versão falhou (ignorado): ${e.message}`);
  }
}

const normTokens = (s) => String(s || '').toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/[^A-Z0-9]+/).filter(Boolean);

// Nome da impressora NESTE computador: 1) mapa manual (machine_names),
// 2) o mesmo nome cadastrado, se existir aqui, 3) automático: uma única
// impressora local cujo nome contém a palavra-chave (ex. cadastro "pizzaria"
// / IMPPIZZARIA -> "PIZZARIA_PC-2" no notebook).
function resolverNomeLocal(printer, locais) {
  const lista = locais || nomesLocais;
  const eu = os.hostname().toLowerCase();
  const mapa = printer.machine_names || {};
  for (const k of Object.keys(mapa)) if (k.toLowerCase() === eu && mapa[k]) return mapa[k];
  if (printer.usb_system_name && lista.includes(printer.usb_system_name)) return printer.usb_system_name;
  const chaves = new Set([...normTokens(printer.name), ...normTokens(String(printer.usb_system_name || '').replace(/^IMP/i, ''))]);
  ['IMP', 'IMPRESSORA', 'PC', 'USB'].forEach((x) => chaves.delete(x));
  if (!chaves.size) return null;
  const achadas = lista.filter((n) => normTokens(n).some((t) => chaves.has(t)));
  return achadas.length === 1 ? achadas[0] : null;
}

async function printOnce(printer, content) {
  if (printer.connection_type === 'network') {
    await printViaNetwork(printer.ip_address, printer.port, content, printer.print_mode === 'raw', printer.paper_width_mm);
  } else if (printer.connection_type === 'usb') {
    if (printer.print_mode === 'raw') {
      // Modo Direto com rede de segurança: se o envio direto (ESC/POS) falhar, imprime pelo driver do Windows
      // na mesma hora — a cozinha nunca fica sem pedido por causa do modo (pedido do dono, 2026-09-29).
      try {
        await printViaUsbRaw(printer.usb_system_name, content, printer.paper_width_mm);
      } catch (e) {
        log(`WARN modo Direto falhou em ${printer.usb_system_name} (${e && e.message}) — imprimindo pelo driver`);
        await printViaUsb(printer.usb_system_name, content, colunasDoPapel(printer.paper_width_mm));
      }
    } else {
      await printViaUsb(printer.usb_system_name, content, colunasDoPapel(printer.paper_width_mm));
    }
  } else {
    throw new Error(`Tipo de conexão não suportado aqui: ${printer.connection_type}`);
  }
}

// 1 retentativa: InvalidPrinterException do Windows aparece sobretudo logo
// depois da impressora ser reconfigurada e some sozinha em segundos. Sem
// isso virava 'error' permanente na fila (achado do agente original).
//
// Mas só repete quando é SEGURO repetir: erro de rede antes de mandar os
// bytes (`podeRepetir`). Erro depois do texto já ter saído nunca chega
// aqui — printViaNetwork resolve nesse caso (ver lá).
//
// USB nunca repete (achado ao vivo, loja Sertão, 2026-09-15): o teste saiu
// impresso 2x com só uma máquina/um app rodando — `Out-Printer` do
// PowerShell pode reportar erro DEPOIS de já ter mandado o conteúdo pro
// spooler do Windows (impressora térmica lenta pra confirmar), e não existe
// um `podeRepetir` confiável pra USB como existe pra socket de rede (não dá
// pra saber se o papel já saiu antes do erro). Repetir às cegas arrisca
// imprimir fisicamente 2x; falhar e deixar 'error' na fila (reenviável na
// aba Impressão) é sempre a escolha mais segura aqui.
// Job de cupom fiscal completo (PDF): conteúdo "@@PDF@@<url>". Só impressora
// USB (Windows): baixa o PDF e manda pro SumatraPDF, que imprime silencioso
// na impressora pelo nome (mesmo mecanismo do 'ntb-print-pdf-silent').
async function printPdfJob(printer, pdfUrl) {
  if (process.platform !== 'win32') throw new Error('Impressão de PDF só no Windows.');
  const sumatraPath = path.join(process.resourcesPath || path.join(__dirname, '..'), 'vendor', 'SumatraPDF.exe');
  if (!fs.existsSync(sumatraPath)) throw new Error('SumatraPDF.exe ausente no pacote instalado');
  const res = await fetch(pdfUrl);
  if (!res.ok) throw new Error(`Falha ao baixar o PDF (HTTP ${res.status})`);
  const tmpFile = path.join(os.tmpdir(), `ntb-cupom-fila-${Date.now()}.pdf`);
  fs.writeFileSync(tmpFile, Buffer.from(await res.arrayBuffer()));
  try {
    await new Promise((resolve, reject) => {
      execFile(sumatraPath, ['-print-to', printer.usb_system_name, '-print-settings', 'noscale', '-silent', '-exit-when-done', tmpFile], { timeout: 30000 },
        (err) => { if (err) reject(err); else resolve(); });
    });
  } finally {
    setTimeout(() => { try { fs.unlinkSync(tmpFile); } catch { /* ignore */ } }, 15000);
  }
}

const LINHAS_MARGEM = 2;
const comMargem = (printer, content) => (printer && printer.bottom_margin && typeof content === 'string' && !content.startsWith('@@PDF@@'))
  ? `${content.replace(/\s+$/, '')}\n${'\n'.repeat(LINHAS_MARGEM)}.`
  : content;

async function printJob(printer, content) {
  content = comMargem(printer, content);
  if (typeof content === 'string' && content.startsWith('@@PDF@@')) {
    await printPdfJob(printer, content.slice(7).trim());
    return;
  }
  if (printer.connection_type !== 'network') {
    await printOnce(printer, content);
    return;
  }
  try {
    await printOnce(printer, content);
  } catch (firstErr) {
    if (!firstErr.podeRepetir) throw firstErr;
    log(`WARN 1a tentativa falhou (${firstErr.message}), tentando de novo em 2s`);
    await new Promise((r) => setTimeout(r, 2000));
    await printOnce(printer, content);
  }
}

function stop() {
  timers.forEach(clearInterval);
  timers = [];
  currentStoreId = null;
  // Invalida qualquer ciclo de impressão em voo (ver `geracao`).
  geracao += 1;
  publicadasPorEstaMaquina = new Set();
}

// Reserva o job para ESTA máquina. O `status=eq.pending` na condição é o que
// faz a reserva ser atômica: o PostgREST vira um `UPDATE ... WHERE id = ? AND
// status = 'pending'`, e o Postgres serializa as duas tentativas — a segunda
// não encontra mais nada pra atualizar e volta lista vazia.
//
// Sem isso (achado da revisão independente), dois computadores com o app
// aberto na mesma loja liam a mesma fila na mesma janela de 3s, os DOIS
// marcavam "printing" e os DOIS imprimiam: pedido dobrado na cozinha. Não
// era hipótese remota — com a impressão embutida no app, ter o app aberto em
// mais de um terminal é o caso normal, não a exceção.
// Marca o resultado da impressão, com 2 tentativas. Achado da revisão
// independente: se o PATCH de "done" falhasse DEPOIS do papel ter saído, o
// job voltava a ser lido como pendente 3s depois e era reimpresso pra
// sempre — impressora térmica cuspindo o mesmo pedido em loop. Se nem
// assim gravar, deixa em `printing` (que ninguém reprocessa) em vez de
// arriscar o loop.
async function marcarJob(jobId, campos) {
  for (let tentativa = 1; tentativa <= 2; tentativa++) {
    try {
      await rest(`print_jobs?id=eq.${jobId}`, { method: 'PATCH', body: JSON.stringify(campos) });
      return true;
    } catch (e) {
      log(`WARN nao consegui gravar o resultado do job (tentativa ${tentativa}): ${e.message}`);
      if (tentativa === 1) await new Promise((r) => setTimeout(r, 1500));
    }
  }
  log(`ERROR job ${jobId} impresso mas sem conseguir gravar o status — fica como "imprimindo" pra NAO reimprimir sozinho`);
  return false;
}

async function reservarJob(jobId) {
  const res = await rest(`print_jobs?id=eq.${jobId}&status=eq.pending`, {
    method: 'PATCH',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({ status: 'printing' }),
  });
  const linhas = await res.json().catch(() => []);
  return Array.isArray(linhas) && linhas.length === 1;
}

// Chamado pelo renderer assim que se sabe QUAL loja está logada (ver
// preload.js/StoreModule.tsx). Não existe config.json nem slug digitado à
// mão como no agente separado: a loja é simplesmente a que está no app.
function start(storeId, options) {
  inicioMotor = Date.now();
  if (!storeId) return { ok: false, reason: 'storeId ausente' };
  if (currentStoreId === storeId) return { ok: true, already: true };
  stop();

  currentStoreId = storeId;
  cfg = { baseUrl: options.baseUrl, anonKey: options.anonKey };
  log = options.log || (() => {});
  log(`INFO motor de impressão iniciado para a loja ${storeId}`);

  let printersById = new Map();
  // nome da impressora -> computadores que a publicaram (discovered_printers).
  // Usado pelo plano B: se o computador dono da impressora USB não pegar o job,
  // outro computador da loja imprime pelo compartilhamento do Windows.
  let donosPorNome = new Map();
  const primeiraVez = new Map();
  // Impressora de REDE que este computador nem conseguiu conectar (nada saiu): o trabalho volta para a fila em vez de virar
  // erro, para outro computador ou um tablet que alcança a impressora imprimir (01/12/2026, Joy: 2 PCs em redes diferentes
  // e o tablet). Este computador dá folga crescente naquela impressora (folgaDaImpressora). Ninguém imprimindo: o trabalho
  // vira erro visível pela varredura de "ninguém imprimiu a tempo" (30 min), como sempre.
  const impressoraPausadaAte = new Map();
  const falhasDeConexao = new Map();

  const refreshPrinters = async () => {
    try {
      const data = await rest(
        `printer_configs?select=*&store_id=eq.${storeId}&is_active=eq.true&connection_type=in.(network,usb)`
      ).then((r) => r.json());
      printersById = new Map((Array.isArray(data) ? data : []).map((p) => [p.id, p]));
      ipsConfigurados = new Set([...printersById.values()].filter((p) => p.connection_type === 'network' && p.ip_address).map((p) => p.ip_address));
      const pub = await rest(`discovered_printers?select=name,machine&store_id=eq.${storeId}&kind=eq.system`).then((r) => r.json());
      const m = new Map();
      for (const r of Array.isArray(pub) ? pub : []) { if (!r.machine) continue; if (!m.has(r.name)) m.set(r.name, new Set()); m.get(r.name).add(r.machine); }
      donosPorNome = m;
    } catch (e) {
      log(`ERROR ao buscar impressoras: ${e.message}`);
    }
  };

  const minhaGeracao = geracao;
  let tickRunning = false;
  let tickIniciouEm = 0;
  let ultimaVarreduraTravados = 0;
  // Job que ficou em "printing" (o app caiu ou o spooler travou no meio) nunca é reimpresso sozinho, para não dobrar o
  // pedido; mas também não pode ficar invisível para sempre: vira "erro" e aparece, reenviável, na aba Impressão.
  const varrerTravados = async () => {
    if (Date.now() - ultimaVarreduraTravados < 60000) return;
    ultimaVarreduraTravados = Date.now();
    try {
      const limite = new Date(Date.now() - 10 * 60 * 1000).toISOString();
      await rest(`print_jobs?store_id=eq.${storeId}&status=eq.printing&created_at=lt.${limite}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: 'error', error_message: 'Travou durante a impressão. Confira o papel e reenvie pela aba Impressão.' }),
      });
      // Job que ninguém pegou dentro da janela de idade nunca será impresso (o ciclo ignora): em vez de ficar
      // "pendente" para sempre sem alarme, vira erro visível e reenviável.
      const limitePendente = new Date(Date.now() - IDADE_MAXIMA_JOB_MS - 60 * 1000).toISOString();
      // Só as últimas 6 h: o acumulado de uma noite inteira não vira uma rajada de alarmes na manhã seguinte.
      const pisoPendente = new Date(Date.now() - 6 * 60 * 60 * 1000).toISOString();
      await rest(`print_jobs?store_id=eq.${storeId}&status=eq.pending&created_at=lt.${limitePendente}&created_at=gt.${pisoPendente}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: 'error', error_message: 'Ninguém imprimiu a tempo (impressora fora do ar ou computador dela desligado). Reenvie pela aba Impressão se ainda precisar.' }),
      });
    } catch (e) { log(`WARN varredura de jobs travados falhou: ${e.message}`); }
  };
  const tick = async () => {
    // Garante no máximo 1 tick por vez: dois Out-Printer simultâneos logo
    // depois de reconfigurar impressora derrubam os dois no Windows (achado
    // ao vivo do agente original, 2026-08-28). A checagem de geração impede
    // o outro caso do mesmo problema: um ciclo da loja ANTERIOR (logout /
    // troca de loja) continuar rodando junto com o da loja nova.
    // Ciclo preso há mais de 3 min (algo pendurou apesar dos tetos): solta a trava, senão a impressão para de vez.
    if (tickRunning && Date.now() - tickIniciouEm > 180000) { log('WARN ciclo de impressão preso há mais de 3 min — liberando'); tickRunning = false; }
    if (tickRunning || printersById.size === 0 || minhaGeracao !== geracao) return;
    tickRunning = true;
    tickIniciouEm = Date.now();
    try {
      await varrerTravados();
      const ids = Array.from(printersById.keys()).join(',');
      const limiteIdade = new Date(Date.now() - IDADE_MAXIMA_JOB_MS).toISOString();
      const jobs = await rest(
        `print_jobs?select=*&store_id=eq.${storeId}&status=eq.pending&printer_config_id=in.(${ids})&created_at=gte.${limiteIdade}&order=created_at.asc&limit=20`
      ).then((r) => r.json());

      for (const job of Array.isArray(jobs) ? jobs : []) {
        if (minhaGeracao !== geracao) return; // trocou de loja no meio da fila
        const printer = printersById.get(job.printer_config_id);
        if (!printer) continue;
        if ((impressoraPausadaAte.get(printer.id) || 0) > Date.now()) continue;
        // Impressora USB só imprime na máquina onde ela está pendurada. Sem
        // isso (achado da revisão independente), o PC da cozinha pegava o job
        // da impressora USB do caixa, o `Out-Printer` falhava porque aquele
        // nome não existe ali, e o job virava "erro" — o pedido NUNCA saía,
        // mesmo com a máquina certa disponível pra imprimir.
        let impressoraDoJob = printer;
        let viaCompartilhamento = false;
        const nomeLocal = printer.connection_type === 'usb' ? resolverNomeLocal(printer) : null;
        if (nomeLocal) impressoraDoJob = { ...printer, usb_system_name: nomeLocal };
        // Lista de impressoras ainda não carregou logo após ligar: espera (até 60s) em vez de
        // tentar pelo nome cadastrado e marcar erro. Depois disso segue o comportamento antigo.
        if (printer.connection_type === 'usb' && !nomeLocal && nomesLocais.length === 0 && Date.now() - inicioMotor < 60000) continue;
        if (printer.connection_type === 'usb' && !nomeLocal && nomesLocais.length > 0) {
          // Plano B (pedido do dono: qualquer computador da loja imprime): se o
          // computador dono da impressora não pegou o job em ~15s, este
          // imprime pelo compartilhamento do Windows (\\dono\impressora).
          const dono = [...(donosPorNome.get(printer.usb_system_name) || [])].find((mq) => mq.toLowerCase() !== os.hostname().toLowerCase());
          if (!dono || process.platform !== 'win32') continue;
          if (!primeiraVez.has(job.id)) primeiraVez.set(job.id, Date.now());
          if (Date.now() - primeiraVez.get(job.id) < 15000) continue;
          impressoraDoJob = { ...printer, usb_system_name: `\\\\${dono}\\${printer.usb_system_name}` };
          viaCompartilhamento = true;
        }
        if (!(await reservarJob(job.id))) {
          log(`INFO "${job.title}" já foi pego por outro computador — ignorando`);
          continue;
        }
        log(`INFO imprimindo "${job.title}" em "${printer.name}"`);
        try {
          await printJob(impressoraDoJob, job.content);
          await marcarJob(job.id, { status: 'done', printed_at: new Date().toISOString() });
          primeiraVez.delete(job.id);
          falhasDeConexao.delete(printer.id);
          log(viaCompartilhamento ? `INFO impresso OK via compartilhamento ${impressoraDoJob.usb_system_name}` : 'INFO impresso OK');
        } catch (printErr) {
          log(`ERROR falhou: ${printErr.message}`);
          // Impressora nem abriu (compartilhamento inexistente, nome errado): nada
          // foi mandado pro papel, então é seguro devolver à fila pro computador
          // certo imprimir; este só tenta de novo daqui a ~1 min.
          const nadaEnviado = /Impressora invalida|Nao abriu a impressora|Esta máquina não tem/i.test(String(printErr.message || ''));
          if (viaCompartilhamento && nadaEnviado) {
            primeiraVez.set(job.id, Date.now() + 45000);
            await marcarJob(job.id, { status: 'pending' });
            continue;
          }
          // Impressora de rede que nem conectou (`semConexao`: nada foi mandado): devolve à fila para outro computador ou
          // tablet que alcança a impressora. Condicional em `printing` para não pisar em ninguém.
          if (printer.connection_type === 'network' && printErr.semConexao) {
            const falhas = (falhasDeConexao.get(printer.id) || 0) + 1;
            falhasDeConexao.set(printer.id, falhas);
            impressoraPausadaAte.set(printer.id, Date.now() + folgaDaImpressora(falhas));
            primeiraVez.delete(job.id);
            log(`WARN não alcancei ${printer.ip_address} (${printErr.message}): devolvido à fila para outro computador ou tablet imprimir`);
            try {
              await rest(`print_jobs?id=eq.${job.id}&status=eq.printing`, { method: 'PATCH', body: JSON.stringify({ status: 'pending' }) });
            } catch (e) { await marcarJob(job.id, { status: 'error', error_message: String(printErr.message || printErr) }); }
            continue;
          }
          // Qualquer outro erro: nunca devolve à fila (o Windows pode acusar erro
          // DEPOIS de já ter mandado pro spooler; reenfileirar imprimiria em dobro).
          // Fica 'error', reenviável na aba Impressão.
          primeiraVez.delete(job.id);
          await marcarJob(job.id, { status: 'error', error_message: String(printErr.message || printErr) });
        }
      }
    } catch (e) {
      log(`ERROR ciclo de impressão (ignorado, tenta de novo): ${e.message}`);
    } finally {
      tickRunning = false;
    }
  };

  refreshPrinters().then(() => {
    sendHeartbeat(storeId, printersById.size);
    syncDiscoveredPrinters(storeId).catch((e) => log(`WARN detecção de impressoras falhou: ${e.message}`));
    syncNetworkPrinters(storeId).catch((e) => log(`WARN varredura de rede falhou: ${e.message}`));
    tick();
  });

  timers.push(setInterval(async () => {
    await refreshPrinters();
    await sendHeartbeat(storeId, printersById.size);
  }, HEARTBEAT_INTERVAL_MS));
  timers.push(setInterval(() => syncDiscoveredPrinters(storeId).catch(() => {}), DISCOVER_INTERVAL_MS));
  timers.push(setInterval(() => syncNetworkPrinters(storeId).catch(() => {}), 60 * 60 * 1000));
  timers.push(setInterval(() => informarFilaWindows(storeId).catch((e) => log(`WARN informe da fila falhou (ignorado): ${e.message}`)), 60000));
  timers.push(setInterval(tick, POLL_INTERVAL_MS));

  return { ok: true };
}

// Impressão USB/compartilhada direto (sem fila do servidor): usa o nome local se
// esta máquina tem a impressora; senão o compartilhamento do Windows do dono.
// Nome da impressora USB para o Windows: a local, se esta máquina tem; senão o compartilhamento do dono.
async function resolverAlvoUsb(printer, donos) {
  if (!nomesLocais.length) { const n = await detectLocalPrinters(); if (n) nomesLocais = n; }
  const local = resolverNomeLocal(printer);
  if (local) return local;
  const eu = os.hostname().toLowerCase();
  const dono = (donos || []).find((m) => m && m.toLowerCase() !== eu);
  if (!dono) throw new Error('Esta máquina não tem essa impressora');
  return `\\\\${dono}\\${printer.usb_system_name}`;
}

async function printDirectUsb(printer, content, donos) {
  content = comMargem(printer, content);
  const raw = printer.print_mode === 'raw';
  const alvo = await resolverAlvoUsb(printer, donos);
  return raw ? printViaUsbRaw(alvo, content, printer.paper_width_mm) : printViaUsb(alvo, content, colunasDoPapel(printer.paper_width_mm));
}

async function listarImpressorasLocais() {
  const n = await detectLocalPrinters();
  if (n) nomesLocais = n;
  return { hostname: os.hostname(), impressoras: nomesLocais };
}

module.exports = { start, stop, folgaDaImpressora, detectNetworkPrinters, toEscPos, qrEscPos, printDirectNetwork: printViaNetwork, printDirectUsb, resolverAlvoUsb, listarImpressorasLocais, resolverNomeLocal };
