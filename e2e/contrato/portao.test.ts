// Seams do portão de migration (tudo puro, sem banco nem rede): versões em loja, ponto de corte da sessão antiga,
// assinatura de função no catálogo, diagnóstico de cada diferença e o texto do relatório.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Chamada } from './contrato.ts'
import {
  lerVersoes, lerArquivoVersoes, achadosSemContrato, versoesAndroid, caminhosDoContrato, pontoDeCorte, chamadasComSessaoAntiga, avaliarAssinatura, assinaturasDoContrato,
  diagnosticar, fallbackSuperado, tentativaDeAppNovo, rotuloDoFluxo, montarRelatorio, numeroDaMigration, extrairPlanoDeVolta, type Achado, type LinhaPg,
  validarInstantaneo, quemSegura, descreverInstantaneo, type Instantaneo,
} from './portao.ts'

const chamada = (o: Partial<Chamada> & { nome: string }): Chamada => ({
  i: 0, tipo: 'rpc', metodo: 'POST', repetir: true, auth: 'anon', sessao: false, cabecalhos: {}, args: {}, status: 200,
  forma: { ok: 'boolean' }, hash: 'h', vezes: 1, ...o,
})

// ---------- versões ----------
test('lerVersoes: aceita linhas de app_instances, junta lojas e tira repetidas', () => {
  const v = lerVersoes([
    { store_id: 'a', loja: 'Joy', machine: 'PC1', platform: 'windows', app_version: '1.2.121' },
    { store_id: 'b', loja: 'Sertão', machine: 'PC1', platform: 'windows', app_version: '1.2.121' },
    { store_id: 'b', loja: 'Sertão', machine: 'PC2', platform: 'windows', app_version: '1.2.120' },
  ])
  assert.deepEqual(v.map((x) => [x.plataforma, x.versao, x.lojas]), [['windows', '1.2.120', ['Sertão']], ['windows', '1.2.121', ['Joy', 'Sertão']]])
})
test('lerVersoes: loja só aparece se o dado existir; formato {plataforma, versao} também vale', () => {
  const v = lerVersoes([{ plataforma: 'windows', versao: '1.2.121' }])
  assert.deepEqual(v, [{ plataforma: 'windows', versao: '1.2.121', lojas: [] }])
})
test('lerVersoes: linha sem versão é recusada com mensagem clara', () => {
  assert.throws(() => lerVersoes([{ platform: 'windows' }]), /sem versão/)
})
test('lerArquivoVersoes: objeto do exportador, lista antiga e formato inválido', () => {
  const novo = lerArquivoVersoes({ geradoEm: '2026-12-08T10:00:00Z', fonte: 'app_instances', versoes: [{ platform: 'windows', app_version: '1.2.121', loja: 'Joy' }, { platform: 'android', app_version: '1.0.55', loja: 'Joy' }] })
  assert.equal(novo.fonte, 'app_instances'); assert.equal(novo.geradoEm, '2026-12-08T10:00:00Z')
  assert.deepEqual(novo.versoes.map((v) => [v.plataforma, v.versao]), [['android', '1.0.55'], ['windows', '1.2.121']])
  const velho = lerArquivoVersoes([{ platform: 'windows', app_version: '1.2.121' }])
  assert.equal(velho.fonte, 'desconhecida'); assert.equal(velho.geradoEm, null)
  assert.throws(() => lerArquivoVersoes({ fonte: 'x' }), /esperado/)
})
test('achadosSemContrato: versão em loja (Windows ou Android) sem contrato reprova com o nome do arquivo esperado', () => {
  const v = lerVersoes([{ platform: 'windows', app_version: '1.2.121' }, { platform: 'windows', app_version: '1.2.122' }, { platform: 'android', app_version: '1.0.54' }, { platform: 'android', app_version: '1.0.55' }])
  const tem = new Set(['vendas-1.2.121.json', 'android-1.0.54.json'])
  const a = achadosSemContrato(v, (f) => tem.has(f))
  assert.deepEqual(a.map((x) => `${x.versao.plataforma} ${x.versao.versao}`).sort(), ['android 1.0.55', 'windows 1.2.122'])
  assert.ok(a.every((x) => x.categoria === 'sem_contrato'))
  assert.match(a.find((x) => x.versao.versao === '1.0.55')!.detalhe, /contratos\/android-1\.0\.55\.json/)
  assert.deepEqual(achadosSemContrato(v, () => true), [])
})
test('versoesAndroid: junta a lista manual e a mais nova publicada', () => {
  const v = versoesAndroid({ sertao: { versao: '1.0.52', confirmadoEm: '2026-12-01' }, joy: { versao: '1.0.54', confirmadoEm: '2026-12-02' } }, '1.0.54')
  assert.deepEqual(v.map((x) => [x.versao, x.lojas]), [['1.0.52', ['sertao']], ['1.0.54', ['joy']]])
  assert.deepEqual(versoesAndroid({}, '1.0.54').map((x) => [x.versao, x.lojas]), [['1.0.54', []]])
})
test('caminhosDoContrato: Windows e Android', () => {
  assert.deepEqual(caminhosDoContrato({ plataforma: 'windows', versao: '1.2.121', lojas: [] }), ['vendas-1.2.121.json'])
  assert.deepEqual(caminhosDoContrato({ plataforma: 'android', versao: '1.0.54', lojas: [] }), ['android-1.0.54.json', 'vendas-android-1.0.54.json'])
})

// ---------- sessão antiga ----------
test('pontoDeCorte: depois do último login do começo do roteiro', () => {
  const cs = [
    chamada({ i: 0, nome: 'authenticate_store_user_secure' }), chamada({ i: 1, nome: 'get_tables_secure' }),
    chamada({ i: 2, nome: 'authenticate_store_user_secure' }), chamada({ i: 3, nome: 'get_tables_secure' }),
    ...Array.from({ length: 20 }, (_, k) => chamada({ i: 4 + k, nome: 'fetch_x' })),
    chamada({ i: 24, nome: 'authenticate_store_user_secure' }),
  ]
  assert.equal(pontoDeCorte(cs), 3) // logins em 0 e 2 (dentro do primeiro quarto do roteiro): corta depois do 2
})
test('pontoDeCorte: roteiro sem login no começo não tem corte', () => {
  assert.equal(pontoDeCorte([chamada({ i: 0, nome: 'get_tables_secure' })]), 0)
})
test('chamadasComSessaoAntiga: só as que usam resposta de login anterior ao corte', () => {
  const cs = [
    chamada({ i: 0, nome: 'authenticate_store_user_secure' }),
    chamada({ i: 1, nome: 'authenticate_store_user_secure' }),
    chamada({ i: 2, nome: 'x', sessao: true, args: { p_token: { $de: { chamada: 0, caminho: 'token' } } } }),
    chamada({ i: 3, nome: 'authenticate_store_user_secure' }),
    chamada({ i: 4, nome: 'y', sessao: true, args: { p_token: { $de: { chamada: 3, caminho: 'token' } } } }),
    chamada({ i: 5, nome: 'z', args: { p_store_id: { $de: { chamada: 0, caminho: 'user.store_id' } } } }),
  ]
  assert.deepEqual(chamadasComSessaoAntiga(cs, 2), [2]) // 4 usa sessão nova; 5 só usa o id da loja, não a sessão
})

// ---------- assinatura no catálogo ----------
const fn = (o: Partial<LinhaPg>): LinhaPg => ({ nome: 'f', args: ['p_a', 'p_b'], modos: null, comPadrao: 0, anon: true, ...o })
test('avaliarAssinatura: função ok, sumida, argumento sumido e sem permissão', () => {
  assert.equal(avaliarAssinatura([fn({})], 'f', ['p_a', 'p_b']).estado, 'ok')
  assert.equal(avaliarAssinatura([], 'f', ['p_a']).estado, 'funcao_sumida')
  const arg = avaliarAssinatura([fn({ args: ['p_a'] })], 'f', ['p_a', 'p_b'])
  assert.equal(arg.estado, 'assinatura_mudou'); assert.match(arg.detalhe, /p_b/)
  const novo = avaliarAssinatura([fn({ args: ['p_a', 'p_b', 'p_token'] })], 'f', ['p_a', 'p_b'])
  assert.equal(novo.estado, 'assinatura_mudou'); assert.match(novo.detalhe, /p_token/) // argumento novo obrigatório: o app antigo não manda
  assert.equal(avaliarAssinatura([fn({ args: ['p_a', 'p_b', 'p_token'], comPadrao: 1 })], 'f', ['p_a', 'p_b']).estado, 'ok') // com padrão não atrapalha
  assert.equal(avaliarAssinatura([fn({ anon: false })], 'f', ['p_a', 'p_b']).estado, 'sem_grant')
})
test('avaliarAssinatura: uma sobrecarga serve, mesmo que outra não sirva', () => {
  const linhas = [fn({ args: ['p_a', 'p_b', 'p_token'] }), fn({ args: ['p_a', 'p_b'] })]
  assert.equal(avaliarAssinatura(linhas, 'f', ['p_a', 'p_b']).estado, 'ok')
})
test('avaliarAssinatura: argumentos OUT não contam', () => {
  assert.equal(avaliarAssinatura([fn({ args: ['p_a', 'saida'], modos: ['i', 'o'] })], 'f', ['p_a']).estado, 'ok')
})
test('assinaturasDoContrato: só rpc que deu certo na gravação, uma por função e conjunto de argumentos', () => {
  const cs = [
    chamada({ nome: 'f', args: { p_a: 1, p_b: 2 } }), chamada({ nome: 'f', args: { p_b: 2, p_a: 1 } }),
    chamada({ nome: 'g', args: { p_a: 1 }, status: 404, erro: { codigo: 'PGRST202', mensagem: 'x' } }),
    chamada({ nome: 'h', tipo: 'tabela', args: {} }),
  ]
  assert.deepEqual(assinaturasDoContrato(cs), [{ nome: 'f', chaves: ['p_a', 'p_b'] }])
})

// ---------- diagnóstico ----------
const obt = (status: number, resposta: unknown) => ({ status, resposta })
test('diagnosticar: igual ao contrato = ok', () => {
  assert.equal(diagnosticar(chamada({ nome: 'f' }), obt(200, { ok: true }), []).tipo, 'ok')
})
test('diagnosticar: função sumida (PGRST202) onde antes respondia', () => {
  const d = diagnosticar(chamada({ nome: 'f' }), obt(404, { code: 'PGRST202', message: 'Could not find the function public.f(p_a) in the schema cache' }), ['status 200 -> 404'])
  assert.equal(d.tipo, 'quebrou'); assert.equal(d.categoria, 'funcao_sumida')
})
test('diagnosticar: sem permissão da chave do app (42501)', () => {
  const d = diagnosticar(chamada({ nome: 'f' }), obt(403, { code: '42501', message: 'permission denied for function f' }), ['status 200 -> 403'])
  assert.equal(d.categoria, 'sem_grant')
})
test('diagnosticar: Sessão vencida / sem permissão onde antes não aparecia', () => {
  const d1 = diagnosticar(chamada({ nome: 'f' }), obt(400, { code: 'P0001', message: 'Sessão vencida. Saia e entre de novo.' }), ['status 200 -> 400'])
  assert.equal(d1.categoria, 'recusa_nova'); assert.match(d1.detalhe, /Sessão vencida/)
  const d2 = diagnosticar(chamada({ nome: 'f' }), obt(200, { success: false, error: 'Você não tem permissão para abrir o caixa' }), ['forma .error: era null, veio string'])
  assert.equal(d2.categoria, 'recusa_nova')
})
test('diagnosticar: formato diferente com a mesma situação', () => {
  const d = diagnosticar(chamada({ nome: 'f' }), obt(200, { ok: true, extra: 1 }), ['forma .x: sumiu'])
  assert.equal(d.categoria, 'formato')
})
test('diagnosticar: erro que já existia na gravação não é recusa nova', () => {
  const c = chamada({ nome: 'f', status: 400, erro: { codigo: 'P0001', mensagem: 'Sessão vencida' }, forma: { code: 'string', message: 'string' } })
  assert.equal(diagnosticar(c, obt(400, { code: 'P0001', message: 'Sessão vencida' }), []).tipo, 'ok')
})
test('diagnosticar: função que NÃO existia na gravação e agora responde 2xx é melhora, não quebra', () => {
  const c = chamada({ nome: 'f', status: 404, erro: { codigo: 'PGRST202', mensagem: 'x' }, forma: { code: 'string', message: 'string' } })
  assert.equal(diagnosticar(c, obt(200, { ok: true }), ['status 404 -> 200', 'forma code: sumiu']).tipo, 'melhorou')
  // mas outro erro no lugar do 404 quebra o app, que só cai no caminho de reserva em PGRST202
  assert.equal(diagnosticar(c, obt(400, { code: 'P0001', message: 'Sessão vencida' }), ['status 404 -> 400']).tipo, 'quebrou')
})

test('diagnosticar: recusa que vem com status 200 e a MESMA forma (caso da 198: {success:false, message:"Sessão vencida"}) também reprova', () => {
  const c = chamada({ nome: 'move_table_v2', forma: { message: 'string', success: 'boolean' }, hash: 'antes' })
  const d = diagnosticar(c, obt(200, { success: false, message: 'Sessão vencida. Saia e entre de novo.' }), [], 'depois')
  assert.equal(d.tipo, 'quebrou'); assert.equal(d.categoria, 'recusa_nova'); assert.match(d.detalhe, /Sessão vencida/)
  // mesmo texto e mesmo hash que na gravação: já era assim, não é novidade
  assert.equal(diagnosticar(c, obt(200, { success: false, message: 'Sessão vencida' }), [], 'antes').tipo, 'ok')
  // sem hash para comparar não inventa recusa
  assert.equal(diagnosticar(c, obt(200, { success: false, message: 'Sessão vencida' }), []).tipo, 'ok')
})

// ---------- caminho de reserva que o app novo não faria ----------
test('fallbackSuperado: a nova funcionava (404 gravado -> agora responde) e a chamada seguinte, igual sem p_token, era só o caminho de reserva', () => {
  const nova = chamada({ i: 657, nome: 'open_cash_shift_secure', status: 404, erro: { codigo: 'PGRST202', mensagem: 'x' }, args: { p_store_id: 'a', p_notes: 'n', p_token: 't' } })
  const reserva = chamada({ i: 658, nome: 'open_cash_shift_secure', args: { p_store_id: 'a', p_notes: 'n' } })
  assert.equal(fallbackSuperado(nova, reserva), true)
  // outra função, ou argumento que a nova não mandava, ou a nova não era 404: não é reserva
  assert.equal(fallbackSuperado(nova, chamada({ i: 658, nome: 'outra', args: { p_store_id: 'a' } })), false)
  assert.equal(fallbackSuperado(nova, chamada({ i: 658, nome: 'open_cash_shift_secure', args: { p_store_id: 'a', p_extra: 1 } })), false)
  assert.equal(fallbackSuperado({ ...nova, status: 200, erro: undefined }, reserva), false)
  // reserva com OUTRO nome: o app tenta create_order_v3 (reenvio sem duplicar) e, se não existe, cai em create_order_secure
  const v3 = chamada({ i: 185, nome: 'create_order_v3', status: 404, erro: { codigo: 'PGRST202', mensagem: 'x' }, args: { p_table_id: 'a', p_client_request_id: 'r', p_token: 't', p_prova: 'p' } })
  assert.equal(fallbackSuperado(v3, chamada({ i: 186, nome: 'create_order_secure', args: { p_table_id: 'a' } })), true)
  assert.equal(fallbackSuperado(v3, chamada({ i: 186, nome: 'cancel_order_item_v2', args: { p_table_id: 'a' } })), false)
  // só dentro da janela
  assert.equal(fallbackSuperado(nova, { ...reserva, i: 670 }), false)
  assert.equal(fallbackSuperado(nova, { ...reserva, i: 663 }), true) // o app lê outras coisas entre a nova e a de reserva
  assert.equal(fallbackSuperado(nova, { ...reserva, args: { p_store_id: 'outra', p_notes: 'n' } }), false) // outro valor: é outra chamada
})

test('tentativaDeAppNovo: a chamada gravada como 404 que tem reserva logo depois é do app novo; o app antigo só faz a reserva', () => {
  const nova = chamada({ i: 10, nome: 'toggle_service_fee_secure', status: 404, erro: { codigo: 'PGRST202', mensagem: 'x' }, args: { p_table_id: 'a', p_token: 't' } })
  const reserva = chamada({ i: 11, nome: 'toggle_service_fee_secure', args: { p_table_id: 'a' } })
  assert.equal(tentativaDeAppNovo([nova, reserva], nova), true)
  assert.equal(tentativaDeAppNovo([nova, reserva], reserva), false)
  // sem reserva depois (ex.: close_cash_shift_v2 que falha hoje): o app antigo também a faz
  assert.equal(tentativaDeAppNovo([nova], nova), false)
})

// ---------- relatório ----------
test('rotuloDoFluxo: nome da função vira o fluxo que o Joaquim conhece', () => {
  assert.equal(rotuloDoFluxo('create_order_secure'), 'Lançar pedido (garçom, balcão, QR, modo Aberto)')
  assert.equal(rotuloDoFluxo('open_cash_shift_secure'), 'Abrir caixa')
  assert.equal(rotuloDoFluxo('toggle_service_fee_secure'), 'Taxa de serviço')
  assert.equal(rotuloDoFluxo('move_table_v2'), 'Trocar mesa')
  assert.equal(rotuloDoFluxo('funcao_que_ninguem_mapeou'), 'funcao_que_ninguem_mapeou')
})
const achado = (o: Partial<Achado>): Achado => ({
  versao: { plataforma: 'windows', versao: '1.2.121', lojas: ['Joy'] }, roteiro: 'caixa-zz-pc', i: 10, nome: 'open_cash_shift_secure', modo: 'nova',
  categoria: 'recusa_nova', detalhe: 'status 200 -> 400: "Sessão vencida"', ...o,
})
test('montarRelatorio: PASSOU quando não há achado, e diz o que foi provado', () => {
  const r = montarRelatorio([], { migration: '199_x.sql', versoes: [{ plataforma: 'windows', versao: '1.2.121', lojas: ['Joy'] }], chamadas: 100, comSessaoAntiga: 12, melhoras: 3, voltaTestada: false })
  assert.equal(r.passou, true)
  assert.match(r.texto, /PASSOU/); assert.match(r.texto, /12 chamadas.*sessão aberta antes/); assert.match(r.texto, /1\.2\.121/)
})
test('montarRelatorio: REPROVOU agrupa por versão e fluxo, cita a loja e a sessão antiga', () => {
  const r = montarRelatorio([
    achado({ i: 10 }), achado({ i: 11, modo: 'antiga' }),
    achado({ nome: 'toggle_service_fee_secure', categoria: 'funcao_sumida', detalhe: 'Could not find the function' }),
  ], { migration: '198_x.sql', versoes: [{ plataforma: 'windows', versao: '1.2.121', lojas: ['Joy'] }], chamadas: 100, comSessaoAntiga: 12, melhoras: 0, voltaTestada: false })
  assert.equal(r.passou, false)
  assert.match(r.texto, /REPROVOU/)
  assert.match(r.texto, /Windows 1\.2\.121/); assert.match(r.texto, /Joy/)
  assert.match(r.texto, /Abrir caixa/); assert.match(r.texto, /2 chamadas/)
  assert.match(r.texto, /Taxa de serviço/); assert.match(r.texto, /sessão aberta antes da migration/)
})
test('montarRelatorio: versão sem contrato reprova (não dá para provar) e diz como resolver', () => {
  const r = montarRelatorio([achado({ nome: '-', categoria: 'sem_contrato', detalhe: 'sem contratos/android-1.0.54.json', i: -1, roteiro: '-', versao: { plataforma: 'android', versao: '1.0.54', lojas: [] } })],
    { migration: 'x.sql', versoes: [], chamadas: 0, comSessaoAntiga: 0, melhoras: 0, voltaTestada: false })
  assert.equal(r.passou, false); assert.match(r.texto, /Android 1\.0\.54/); assert.match(r.texto, /sem contrato/i)
})

// ---------- migration e volta ----------
test('numeroDaMigration e extrairPlanoDeVolta', () => {
  assert.equal(numeroDaMigration('/x/supabase/migrations/198_seguranca.sql'), '198')
  assert.equal(numeroDaMigration('/x/nova.sql'), null)
  const sql = ['-- 199: x', 'begin;', 'select 1;', 'commit;', '--', '-- PLANO DE VOLTA ATRÁS (rodar só se precisar):', '--', '-- begin;', '-- drop function f();', '-- commit;'].join('\n')
  assert.equal(extrairPlanoDeVolta(sql), 'begin;\ndrop function f();\ncommit;\n')
  assert.equal(extrairPlanoDeVolta('select 1;'), null)
})

// ---------- instantâneo do banco: tem de ser o backup noturno DA PRODUÇÃO, de no máximo 24 h ----------
const AGORA = new Date('2026-12-09T15:00:00Z')
const inst = (o: Partial<Instantaneo> = {}): Instantaneo => ({ origem: 'produção', backup_nome: 'vendas-2026-12-09.dump', backup_data: '2026-12-09T06:00:00Z', backup_bytes: 12345, ...o })
test('validarInstantaneo: backup da produção de 9 h atrás vale', () => {
  assert.deepEqual(validarInstantaneo(inst(), AGORA), [])
})
test('validarInstantaneo: sem registro nenhum recusa e manda refazer', () => {
  const p = validarInstantaneo(null, AGORA)
  assert.equal(p.length, 1); assert.match(p[0], /sem registro de origem/); assert.match(p[0], /banco\.sh refazer/)
})
test('validarInstantaneo: origem que não é produção (foto simulada, cópia à mão) recusa', () => {
  assert.match(validarInstantaneo(inst({ origem: 'simulada' }), AGORA).join('|'), /origem.*produção/)
  assert.match(validarInstantaneo(inst({ origem: undefined as any }), AGORA).join('|'), /origem.*produção/)
})
test('validarInstantaneo: mais de 24 h recusa dizendo há quantas horas; 23 h ainda vale', () => {
  assert.match(validarInstantaneo(inst({ backup_data: '2026-12-08T14:00:00Z' }), AGORA).join('|'), /velho.*25 h.*24 h/)
  assert.deepEqual(validarInstantaneo(inst({ backup_data: '2026-12-08T16:30:00Z' }), AGORA), [])
})
test('validarInstantaneo: data ausente, ilegível ou no futuro recusa; sem nome do backup recusa', () => {
  assert.match(validarInstantaneo(inst({ backup_data: undefined as any }), AGORA).join('|'), /backup_data/)
  assert.match(validarInstantaneo(inst({ backup_data: 'ontem' }), AGORA).join('|'), /backup_data/)
  assert.match(validarInstantaneo(inst({ backup_data: '2026-12-10T15:00:00Z' }), AGORA).join('|'), /futuro/)
  assert.match(validarInstantaneo(inst({ backup_nome: '' }), AGORA).join('|'), /backup_nome/)
})
test('descreverInstantaneo: nome, data no fuso da loja e origem', () => {
  assert.equal(descreverInstantaneo(inst()), 'backup noturno da produção vendas-2026-12-09.dump (feito em 09/12/2026 03:00)')
})
test('lerVersoes: guarda quando cada loja foi vista e em quais computadores (formato do exportador)', () => {
  const v = lerVersoes([
    { platform: 'windows', app_version: '1.2.120', loja: 'ODARA', visto: '2026-12-04T18:00:00Z', maquinas: ['PC-CAIXA', 'PC2'] },
    { platform: 'windows', app_version: '1.2.120', loja: 'Joy', visto: '2026-12-08T12:00:00Z' },
  ])
  assert.deepEqual(v[0].lojas, ['Joy', 'ODARA'])
  assert.deepEqual(v[0].onde, [
    { loja: 'Joy', visto: '2026-12-08T12:00:00Z' },
    { loja: 'ODARA', visto: '2026-12-04T18:00:00Z', maquinas: ['PC-CAIXA', 'PC2'] },
  ])
})
test('quemSegura: lista loja, versão, computador e dia em que foi vista', () => {
  const v = { plataforma: 'windows' as const, versao: '1.2.120', lojas: ['ODARA'], onde: [{ loja: 'ODARA', visto: '2026-12-04T18:00:00Z', maquinas: ['PC-CAIXA'] }] }
  assert.deepEqual(quemSegura(v), ['ODARA 1.2.120 (PC-CAIXA) visto em 04/12'])
  assert.deepEqual(quemSegura({ plataforma: 'windows', versao: '1.2.120', lojas: ['Joy'] }), ['Joy 1.2.120'])
  assert.deepEqual(quemSegura({ plataforma: 'android', versao: '1.0.54', lojas: [] }), [])
})
test('montarRelatorio: REPROVOU diz QUAL loja e computador segura a publicação, e o JSON leva a mesma lista', () => {
  const v = { plataforma: 'windows' as const, versao: '1.2.120', lojas: ['ODARA'], onde: [{ loja: 'ODARA', visto: '2026-12-04T18:00:00Z', maquinas: ['PC-CAIXA'] }] }
  const r = montarRelatorio([achado({ versao: v })], { migration: '198_x.sql', versoes: [v], chamadas: 10, comSessaoAntiga: 1, melhoras: 0, voltaTestada: false, instantaneo: inst() })
  assert.match(r.texto, /Quem segura a publicação: ODARA 1\.2\.120 \(PC-CAIXA\) visto em 04\/12/)
  assert.deepEqual(r.seguram, [{ plataforma: 'windows', versao: '1.2.120', lojas: ['ODARA 1.2.120 (PC-CAIXA) visto em 04/12'] }])
  assert.match(r.texto, /Banco de prova: backup noturno da produção vendas-2026-12-09\.dump/)
})
test('montarRelatorio: versão sem loja registrada reprova sem inventar loja', () => {
  const v = { plataforma: 'android' as const, versao: '1.0.54', lojas: [] }
  const r = montarRelatorio([achado({ versao: v })], { migration: 'x.sql', versoes: [v], chamadas: 1, comSessaoAntiga: 0, melhoras: 0, voltaTestada: false })
  assert.match(r.texto, /Quem segura a publicação: nenhuma loja registrada/)
})
test('montarRelatorio: PASSOU também registra de qual backup da produção veio a prova', () => {
  const r = montarRelatorio([], { migration: '213_x.sql', versoes: [], chamadas: 1, comSessaoAntiga: 0, melhoras: 0, voltaTestada: true, instantaneo: inst() })
  assert.match(r.texto, /PASSOU/); assert.match(r.texto, /Banco de prova: backup noturno da produção vendas-2026-12-09\.dump \(feito em 09\/12\/2026 03:00\)/)
  assert.deepEqual(r.seguram, [])
})
