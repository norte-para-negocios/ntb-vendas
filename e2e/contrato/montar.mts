// Junta os roteiros gravados (um por robô) no contrato da versão e confere a cobertura contra o que o código dela chama.
// Uso: npx tsx e2e/contrato/montar.mts --versao=1.2.121 --plataforma=windows --codigo=<pasta do checkout da versão> --saida=contratos/vendas-1.2.121.json <roteiro.json>...
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { limparDisp } from './contrato.ts'

const arg = (n: string) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=')
const versao = arg('versao')!; const plataforma = arg('plataforma')!; const codigo = path.resolve(arg('codigo')!); const saida = path.resolve(arg('saida')!)
// Opcionais (contrato do Android): --metodo= explica como foi gravado; --nao-cobre= lista (separada por |) do que o contrato NÃO prova.
const metodo = arg('metodo'); const naoCobre = arg('nao-cobre')?.split('|').map((x) => x.trim()).filter(Boolean)
const arquivos = process.argv.slice(2).filter((a) => !a.startsWith('--'))
if (!versao || !plataforma || !arquivos.length) { console.error('uso: --versao= --plataforma= --codigo= --saida= roteiro.json...'); process.exit(2) }

const roteiros = arquivos.map((f) => JSON.parse(fs.readFileSync(f, 'utf8')))
const commit = execFileSync('/usr/bin/git', ['-C', codigo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()

// O que o código dessa versão chama (nomes escritos no código; nome montado na hora aparece como "dinâmico").
const grep = execFileSync('/usr/bin/grep', ['-rhoE', '\\.rpc\\(\\s*[^,)]{1,80}', ...['app', 'lib', 'components', 'context'].map((d) => path.join(codigo, d))], { encoding: 'utf8', maxBuffer: 1 << 26 })
const noCodigo = new Set<string>(); let dinamicas = 0
for (const l of grep.split('\n').filter(Boolean)) {
  const lits = [...l.matchAll(/['"]([a-z0-9_]+)['"]/g)].map((m) => m[1])
  if (lits.length) lits.forEach((x) => noCodigo.add(x)); else dinamicas++
}
for (const r of roteiros) for (const c of r.chamadas) if (c.disp) c.disp = limparDisp(c.disp)
const chamadas = roteiros.flatMap((r) => r.chamadas)
const gravadas = new Map<string, { vezes: number; comSessao: number; semSessao: number; status: Set<number> }>()
const tabelas = new Map<string, { vezes: number; metodos: Set<string> }>()
for (const c of chamadas) {
  if (c.tipo === 'rpc') {
    const g = gravadas.get(c.nome) ?? { vezes: 0, comSessao: 0, semSessao: 0, status: new Set<number>() }
    g.vezes += c.vezes; c.sessao ? (g.comSessao += c.vezes) : (g.semSessao += c.vezes); g.status.add(c.status); gravadas.set(c.nome, g)
  } else if (c.tipo === 'tabela') {
    const t = tabelas.get(c.nome) ?? { vezes: 0, metodos: new Set<string>() }
    t.vezes += c.vezes; t.metodos.add(c.metodo); tabelas.set(c.nome, t)
  }
}
const contrato = {
  versao: 1, app: 'norte-vendas', plataforma, appVersao: versao, commit, gravadoEm: new Date().toISOString().slice(0, 10),
  banco: 'cópia local do Vendas com a migration 198 desfeita (plano de volta dela), igual à produção desde 01/12/2026; ver e2e/contrato/banco.sh',
  ...(metodo ? { metodo } : {}), ...(naoCobre?.length ? { naoCobre } : {}),
  segredos: 'senha, token, CPF, e-mail e telefone mascarados; só forma e hash da resposta, nunca o conteúdo',
  cobertura: {
    funcoesGravadas: [...gravadas.keys()].sort().length,
    funcoesNoCodigo: noCodigo.size,
    chamadasDeNomeMontadoNaHora: dinamicas,
    funcoesDoCodigoSemChamadaGravada: [...noCodigo].filter((x) => !gravadas.has(x)).sort(),
    funcoesGravadasForaDaListaDoCodigo: [...gravadas.keys()].filter((x) => !noCodigo.has(x)).sort(),
    tabelas: Object.fromEntries([...tabelas].sort().map(([k, v]) => [k, { vezes: v.vezes, metodos: [...v.metodos].sort() }])),
    funcoes: Object.fromEntries([...gravadas].sort().map(([k, v]) => [k, { vezes: v.vezes, comSessao: v.comSessao, semSessao: v.semSessao, status: [...v.status].sort() }])),
  },
  roteiros: roteiros.map((r) => ({ rotulo: r.rotulo, chamadas: r.chamadas })),
}
fs.mkdirSync(path.dirname(saida), { recursive: true })
fs.writeFileSync(saida, JSON.stringify(contrato))
console.log(`contrato ${path.relative(process.cwd(), saida)}: ${roteiros.length} roteiro(s), ${chamadas.length} chamadas, ${gravadas.size} funções, ${tabelas.size} tabelas; código tem ${noCodigo.size} funções por nome + ${dinamicas} chamadas de nome montado; sem gravação: ${contrato.cobertura.funcoesDoCodigoSemChamadaGravada.length}`)
