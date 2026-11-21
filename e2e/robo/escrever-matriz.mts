// Gera e2e/robo/matriz-permissoes.md a partir da saída de uma rodada do robô de permissões (.local-data/robo/<rodada>/matriz-observada.json).
// Uso: npx tsx e2e/robo/escrever-matriz.mts <rodada>
import fs from 'node:fs'
import path from 'node:path'
import { matrizMd, tabelaMd, type Observacao } from './permissoes.ts'

const RAIZ = path.resolve(import.meta.dirname, '..', '..')
const rodada = process.argv[2]
if (!rodada) { console.error('uso: escrever-matriz.mts <rodada>'); process.exit(2) }
const dado = JSON.parse(fs.readFileSync(path.join(RAIZ, '.local-data', 'robo', rodada, 'matriz-observada.json'), 'utf8')) as { obs: Observacao[]; infos: string[]; falhas: { tipo: string; gravidade: number; loja: string; cargo: string; tela: string; passo: string; esperado: string; mostrado: string }[] }
const resumo = JSON.parse(fs.readFileSync(path.join(RAIZ, '.local-data', 'robo', rodada, 'resumo-permissoes.json'), 'utf8'))

const L: string[] = []
L.push('# Matriz de permissões do Norte Vendas (cargo x ação)', '')
L.push('Gerada pelo robô `npm run robo:permissoes` (ticket 17) na CÓPIA LOCAL (ODARA, ZZ e Sertão), pela tela (botões e cadeados) e por RPC direta com a chave anônima. Nada foi corrigido: cada furo está na seção "Furos e divergências" para o ticket 25.', '')
L.push(`Rodada: ${resumo.conferencias} conferências, ${resumo.ok} sem diferença, ${resumo.furos} falhas de gravidade 1 (acesso/dinheiro) e ${resumo.divergencias} de gravidade 2.`, ...(resumo.nota ? [resumo.nota] : []), '')
L.push('## A regra (de onde vem)', '')
L.push('- `lib/rolePermissions.ts` (tela) e `operator_can_secure` (servidor, migrations 159 e 178): dono e conta universal fazem tudo; modo Aberto nunca; a permissão individual `trocas` cobre cancelar item, cancelar pedido, trocar mesa e mover item; `supervisiona_caixa` cobre cancelar pedido; depois vale a matriz salva da loja (`stores.config.role_permissions`, Equipe > Permissões); sem valor salvo, o gerente faz as 4 ações e o caixa só cancela item e pedido; garçom nenhuma.')
L.push('- Cancelar (item, parte de item, pedido, KDS) sempre pede a senha de quem AUTORIZA (migrations 178 e 183): qualquer pessoa abre a janela e pede; quem decide é o dono da senha. Senha única por loja (158). 10 erros = trava de 1 minuto por loja (a 10ª ainda responde "inválida"; um acerto zera o contador). `cancel_free_minutes` > 0 dispensa a senha logo depois de lançar (desligado nas 3 lojas).')
L.push('- Abas (R2): garçom e caixa só abrem a aba cuja chave está `true`; gerente abre a menos que esteja `false`; Caixa exige `true`; Aberto só Mesas. Cardápio = aba Cardápio; Configurações = aba Administração.')
L.push('- O garçom que entra no PC cai na tela livre de Mesas (modo Aberto): na tela ele É o Aberto. Por isso, na coluna "garçom" da tela, vale a regra do Aberto (o botão "Mover item" aparece e a senha de quem autoriza decide).')
L.push('- Desconto: o app não tem permissão de "desconto"; os caminhos reais são a forma "Cortesia" no pagamento (100%) e a taxa de serviço. A tela só oferece Cortesia a quem recebe pagamento (com o módulo Caixa ligado, só quem tem a chave `caixa`). Cupom está desligado.')
L.push('- Cargos: "caixa (com trocas)" é o login `caixa.<loja>` da semente (chave `trocas`); "caixa (sem trocas)" é uma pessoa criada só na cópia, sem `trocas`, que é o caixa padrão real.', '')
L.push('## Esperado pela regra', '', matrizMd(dado.obs, 'esperado'), '')
L.push('## Observado (sim = a ação funcionou ou o botão apareceu; "✘ (esperado X)" = diferente da regra)', '', matrizMd(dado.obs, 'observado'), '')
L.push('Canal "tela": botão visível (cancelar, mover, trocar), forma Cortesia disponível, área do menu SEM cadeado (Caixa, Cardápio, Administração). Canal "RPC": a mesma ação chamada direto no servidor em nome da pessoa (uuid dela e/ou a senha dela como autorizadora). Em "cancelar" a tela mostra o botão a todos (a senha decide); a coluna RPC mostra quem de fato autoriza.', '')
L.push('## Contexto das lojas', '', ...dado.infos.map((i) => `- ${i}`), '')
const grupos = new Map<string, typeof dado.falhas>()
for (const f of dado.falhas) { const k = `${f.gravidade}|${f.tela}|${f.passo}`; grupos.set(k, [...(grupos.get(k) ?? []), f]) }
L.push('## Furos e divergências (para o ticket 25; nada foi corrigido)', '')
for (const g of [1, 2, 3]) {
  const itens = [...grupos.entries()].filter(([k]) => k.startsWith(`${g}|`)).sort(([a], [b]) => a.localeCompare(b))
  if (!itens.length) continue
  L.push(`### Gravidade ${g}${g === 1 ? ' (acesso ou dinheiro)' : g === 2 ? ' (trava/erro/regra diferente)' : ''}: ${itens.length}`, '')
  L.push(tabelaMd(['Tela/RPC', 'Passo', 'Quem', 'Lojas', 'Esperado', 'Mostrado'], itens.map(([, fs_]) => [fs_[0].tela, fs_[0].passo, [...new Set(fs_.map((f) => f.cargo))].join(', '), [...new Set(fs_.map((f) => f.loja))].join(', '), fs_[0].esperado, fs_[0].mostrado])), '')
}
fs.writeFileSync(path.join(RAIZ, 'e2e', 'robo', 'matriz-permissoes.md'), L.join('\n'))
console.log('matriz-permissoes.md escrita')
