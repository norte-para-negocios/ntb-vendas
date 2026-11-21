// Coletor que roda dentro da página (só lê o DOM; não clica em nada). Fica sem imports: o Playwright serializa a função.
export function coletar() {
  const raiz = document.querySelector('main') ?? document.body
  const visivel = (e: Element) => {
    const r = (e as HTMLElement).getBoundingClientRect()
    const s = getComputedStyle(e as HTMLElement)
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'
  }
  const texto = (raiz as HTMLElement).innerText ?? ''
  const titulo = (document.querySelector('h2, header h1') as HTMLElement | null)?.innerText?.trim() ?? ''
  // Só a primeira linha: cartões e áreas trazem embaixo um resumo que muda com os dados ("2 contas hoje", "Nenhum caixa aberto").
  const rot = (e: Element) => (((e as HTMLElement).innerText || '').split('\n').map((l) => l.trim()).find(Boolean) || e.getAttribute('aria-label') || e.getAttribute('title') || (e as HTMLInputElement).value || '').trim().replace(/\s+/g, ' ').replace(/\d+/g, '#').slice(0, 80)
  const acoes: { texto: string; tipo: string }[] = []
  const vistos = new Set<string>()
  for (const e of raiz.querySelectorAll('button, [role=button], [role=tab], input[type=submit], a[href]')) {
    if (!visivel(e)) continue
    const ehLink = e.tagName === 'A'
    if (ehLink && e.closest('tbody, [role=row], [role=grid], [role=gridcell]')) continue
    const tipo = ehLink ? 'link' : e.getAttribute('role') === 'tab' ? 'aba' : 'botão'
    const t = rot(e) || '(ícone sem rótulo)'
    const k = `${tipo}|${t}`
    if (vistos.has(k)) continue
    vistos.add(k)
    acoes.push({ texto: t, tipo })
    if (acoes.length >= 150) break
  }
  // texto cortado: conteúdo escondido por overflow sem reticências
  const cortados: string[] = []
  let totalCortados = 0
  for (const e of raiz.querySelectorAll('*')) {
    const h = e as HTMLElement
    if (!h.innerText || h.clientWidth < 8 || !visivel(h)) continue
    const s = getComputedStyle(h)
    if (!/^(hidden|clip)$/.test(s.overflowX)) continue
    if (s.textOverflow === 'ellipsis' || /nowrap/.test(s.whiteSpace) && s.textOverflow === 'ellipsis') continue
    // faixa de rolagem proposital (pílulas, categorias): overflow escondido + rolagem interna não é texto cortado
    if (h.scrollWidth > h.clientWidth + 2) {
      totalCortados++
      if (cortados.length < 5) cortados.push(`${h.tagName.toLowerCase()} "${h.innerText.trim().replace(/\s+/g, ' ').slice(0, 50)}" (largura ${h.clientWidth}px, conteúdo ${h.scrollWidth}px)`)
    }
  }
  const estouro = document.documentElement.scrollWidth > window.innerWidth + 2
  let overlay = ''
  const portal = document.querySelector('nextjs-portal') as (Element & { shadowRoot: ShadowRoot | null }) | null
  const t = portal?.shadowRoot?.textContent ?? ''
  if (/Runtime|Build Error|Unhandled|Application error/i.test(t)) overlay = t.replace(/\s+/g, ' ').slice(0, 200)
  const semConteudoUtil = texto.trim().length < 3 && acoes.length === 0
  return { texto, titulo, acoes, cortados, totalCortados, estouro, overlay, semConteudoUtil, temMain: !!document.querySelector('main') }
}

/** Assinatura do que está na tela: muda enquanto dados chegam (realtime/polling); estável = pronto para medir. */
export function assinatura() {
  const m = (document.querySelector('main') ?? document.body) as HTMLElement
  return `${m.innerText.length}|${m.querySelectorAll('button,a[href]').length}|${document.querySelectorAll('[aria-busy=true],.animate-pulse').length}`
}
