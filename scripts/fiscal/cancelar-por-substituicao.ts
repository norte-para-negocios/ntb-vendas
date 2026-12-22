// Cancelamento por substituição de NFC-e (evento 110112): venda com DUAS notas autorizadas, a normal e a de contingência.
// Cancela a NORMAL (tpEmis=1); a de CONTINGÊNCIA (tpEmis=9) fica valendo. Não estorna a venda, o caixa nem o estoque.
//
//   homologacao <loja-like> [--mesma-ordem]        emite um par de teste (sem valor fiscal) e cancela; não toca no banco
//   producao <id nota normal> <id nota contingência>                      SÓ CONFERE, não envia nada
//   producao <id nota normal> <id nota contingência> --enviar=<8 últimos dígitos da chave a cancelar>   ENVIA à SEFAZ
//
// rodar com: npx tsx --env-file=.env.local scripts/fiscal/cancelar-por-substituicao.ts ...
import fs from 'node:fs';
import { getSupabaseAdmin } from '../../lib/supabaseAdmin';
import { carregarCredenciaisFiscaisDaLoja } from '../../lib/fiscal/carregarCredenciaisFiscaisDaLoja';
import {
  assinarEvento, ehCancelamentoHomologado, extrairAutorizacaoDoNfeProc, montarEventoCancelamentoPorSubstituicao, montarProcEvento, transmitirEvento,
} from '../../lib/fiscal/cancelamento';
import { impedimentosDaSubstituicao, limiteSubstituicao, resumoDaNota } from '../../lib/fiscal/substituicao';
import { consultarSituacaoChave, resolverEndpointsNfceConsulta, transmitirNota } from '../../lib/fiscal/soap';
import { emitirNfceOffline, type KitContingencia } from '../../lib/fiscal/emitirOffline';
import { itensDaVenda, montarParamsDaVenda, type ItemVenda } from '../../lib/fiscal/paramsDaVenda';
import { montarXmlNota } from '../../lib/fiscal/xml';
import { assinarXmlNota } from '../../lib/fiscal/assinatura';
import { inserirSuplNoXmlAssinado, montarQrCode } from '../../lib/fiscal/qrcode';
import { salvarNotaAutorizada } from '../../lib/fiscal/salvarNotaAutorizada';

const JUSTIFICATIVA = 'NFC-e emitida em duplicidade com a NFC-e de contingencia da mesma venda';
const admin = getSupabaseAdmin();

async function homologacao(lojaLike: string, mesmaOrdem: boolean) {
  const { data: loja } = await admin.from('stores').select('id, name, cnpj').ilike('name', `%${lojaLike}%`).single();
  if (!loja) throw new Error('loja não encontrada');
  const cred = await carregarCredenciaisFiscaisDaLoja(admin, loja.id);
  const { data: sec } = await admin.from('store_fiscal_config_secrets').select('csc_homologacao, cscid_homologacao').eq('store_id', loja.id).single();
  if (!sec?.csc_homologacao || !sec.cscid_homologacao) throw new Error('loja sem CSC de homologação');
  const config = { ...cred.config, ambiente: 'homologacao' as const };
  const cnpj = String(loja.cnpj).replace(/\D/g, '');
  const item = (name: string, omie_codigo: string, ncm: string, price_at_time: number): ItemVenda => ({ quantity: 1, price_at_time, product: { name, omie_codigo, ncm } });
  const a = item('Long Corona', '90171', '22030000', 17.9), b = item('Suco Jarra', '90535', '20098919', 26.9);
  const produtoTaxa = { name: 'Taxa de Serviço', omie_codigo: '90875', ncm: '00000000' };
  // Pagamento maior que os itens = taxa de serviço, como na venda real.
  const pagamentos = [{ method: 'CASH', amount: 49.28 }];
  const numero = 100000 + Math.floor(Math.random() * 800000);

  const nota = montarXmlNota(montarParamsDaVenda({ config, cnpjLoja: cnpj, modelo: '65', serie: 98, numero, itensXml: itensDaVenda([a, b]), produtoTaxa, pagamentos }));
  let xmlNormal = assinarXmlNota(nota.xml, nota.infNFeId, cred.certPem, cred.keyPem);
  const { urlQrCode, urlChave } = resolverEndpointsNfceConsulta('homologacao');
  xmlNormal = inserirSuplNoXmlAssinado(xmlNormal, montarQrCode({ chave: nota.chave, tpAmb: 2, idCsc: sec.cscid_homologacao, csc: sec.csc_homologacao, urlQrCode, urlChave }).supl);
  const kit = { versao: 1, storeId: loja.id, deviceId: 'teste', nomeLoja: loja.name, cnpjLoja: cnpj, endereco: '', config, produtoTaxa, csc: sec.csc_homologacao, idCsc: sec.cscid_homologacao, certPem: cred.certPem, keyPem: cred.keyPem, serie: 99, ultimoNumero: 0, geradoEm: '' } as KitContingencia;
  const cont = emitirNfceOffline(kit, { itens: mesmaOrdem ? [a, b] : [b, a], pagamentos }, numero);
  for (const x of [xmlNormal, cont.xml]) if (!x.includes('<tpAmb>2</tpAmb>') || x.includes('<tpAmb>1</tpAmb>')) throw new Error('XML não é de homologação: abortado');

  console.log('conferência local:', JSON.stringify(impedimentosDaSubstituicao(resumoDaNota(xmlNormal), resumoDaNota(cont.xml))));
  const envio = { modelo: '65' as const, ambiente: 'homologacao' as const, certPem: cred.certComCadeia, keyPem: cred.keyPem };
  const r1 = await transmitirNota({ ...envio, xmlAssinadoComSupl: xmlNormal });
  console.log(`normal        ${numero}/98: ${r1.cStat} ${r1.xMotivo}`);
  const r2 = await transmitirNota({ ...envio, xmlAssinadoComSupl: cont.xml });
  console.log(`contingência  ${numero}/99: ${r2.cStat} ${r2.xMotivo}`);
  if (r1.cStat !== '100' || r2.cStat !== '100' || !r1.protocolo) throw new Error('par de teste não autorizado; evento não enviado');

  const ev = montarEventoCancelamentoPorSubstituicao({ chave: nota.chave, chaveSubstituta: cont.chave, protocolo: r1.protocolo, justificativa: JUSTIFICATIVA, tpAmb: 2 });
  const r = await transmitirEvento({ ...envio, eventoAssinado: assinarEvento(ev.xml, ev.id, cred.certPem, cred.keyPem) });
  console.log(`evento 110112: lote=${r.cStatLote} cStat=${r.cStat} ${r.xMotivo} protocolo=${r.protocolo ?? '-'}`);
  if (!r.cStat) console.log(r.httpStatus, r.xmlBruto.slice(0, 800));
  for (const [n, chave] of [['normal', nota.chave], ['contingência', cont.chave]]) {
    const s = await consultarSituacaoChave({ ...envio, chave });
    console.log(`depois, ${n}: ${s.situacao} ${s.cStat} ${s.xMotivo}`);
  }
}

async function producao(idNormal: string, idCont: string, enviar: string | null) {
  const { data: linhas } = await admin.from('fiscal_notas').select('*').in('id', [idNormal, idCont]);
  const normal = linhas?.find((l) => l.id === idNormal), cont = linhas?.find((l) => l.id === idCont);
  if (!normal || !cont) throw new Error('notas não encontradas');
  if (normal.store_id !== cont.store_id || normal.order_id !== cont.order_id || !normal.order_id) throw new Error('as notas não são da mesma venda');
  if (normal.ambiente !== 'producao' || cont.ambiente !== 'producao') throw new Error('as duas notas precisam ser de produção');
  if (normal.status !== 'autorizada' || !normal.xml_path || !cont.xml_contingencia) throw new Error('falta a nota normal autorizada com XML ou o XML da contingência');
  const { data: arq } = await admin.storage.from('fiscal-documentos').download(normal.xml_path);
  if (!arq) throw new Error('XML da nota normal não encontrado');
  const xmlNormal = await arq.text();
  const a = resumoDaNota(xmlNormal), b = resumoDaNota(cont.xml_contingencia);
  if (a.chave !== normal.chave_acesso || b.chave !== cont.chave_acesso || !a.chave || !b.chave) throw new Error('chave do XML não confere com o banco');
  const bloqueios = impedimentosDaSubstituicao(a, b);
  const aut = extrairAutorizacaoDoNfeProc(xmlNormal);
  const limite = limiteSubstituicao(aut.dhRecbto ?? '');
  if (aut.nProt !== normal.protocolo) bloqueios.push('protocolo do XML não confere com o banco');
  if (!(Date.now() < limite.getTime())) bloqueios.push('prazo de 168 horas vencido');

  const cred = await carregarCredenciaisFiscaisDaLoja(admin, normal.store_id);
  if (cred.cnpjCertificado && cred.cnpjCertificado !== a.chave.slice(6, 20)) bloqueios.push('certificado é de outro CNPJ');
  const envio = { modelo: '65' as const, ambiente: 'producao' as const, certPem: cred.certComCadeia, keyPem: cred.keyPem };
  const sa = await consultarSituacaoChave({ ...envio, chave: a.chave });
  const sb = await consultarSituacaoChave({ ...envio, chave: b.chave });
  if (sa.situacao !== 'autorizada') bloqueios.push(`nota normal na SEFAZ: ${sa.situacao}`);
  if (sb.situacao !== 'autorizada') bloqueios.push(`nota de contingência na SEFAZ: ${sb.situacao}`);
  console.log(`CANCELAR  ${normal.numero}/${normal.serie} R$ ${a.vNF} ${a.chave} (${sa.situacao})`);
  console.log(`MANTER    ${cont.numero}/${cont.serie} R$ ${b.vNF} ${b.chave} (${sb.situacao})`);
  console.log(`prazo: ${limite.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })} | bloqueios: ${bloqueios.join('; ') || 'nenhum'}`);
  if (bloqueios.length) throw new Error('não dá para enviar');
  if (enviar === null) return console.log(`SÓ CONFERÊNCIA, nada foi enviado. Para enviar: --enviar=${a.chave.slice(-8)}`);
  if (enviar !== a.chave.slice(-8)) throw new Error('confirmação não confere com a chave a cancelar; nada foi enviado');

  const { data: itens } = await admin.from('order_items').select('id').eq('fiscal_nota_id', idNormal);
  const ev = montarEventoCancelamentoPorSubstituicao({ chave: a.chave, chaveSubstituta: b.chave, protocolo: normal.protocolo, justificativa: JUSTIFICATIVA, tpAmb: 1 });
  const assinado = assinarEvento(ev.xml, ev.id, cred.certPem, cred.keyPem);
  const r = await transmitirEvento({ ...envio, eventoAssinado: assinado });
  console.log(`evento 110112: lote=${r.cStatLote} cStat=${r.cStat} ${r.xMotivo} protocolo=${r.protocolo ?? '-'}`);
  if (!ehCancelamentoHomologado(r.cStat) || !r.retEventoXml) throw new Error('SEFAZ não registrou o cancelamento; o banco não foi alterado');

  // Daqui em diante a nota ESTÁ cancelada: primeiro guarda o comprovante em arquivo, depois acerta o banco.
  const proc = montarProcEvento(assinado, r.retEventoXml);
  const arquivo = `./cancelamento-substituicao-${a.chave}.xml`;
  fs.writeFileSync(arquivo, proc);
  console.log('comprovante:', arquivo);
  const { error: e1 } = await admin.from('fiscal_notas').update({
    status: 'cancelada', cancelada_em: new Date(r.dhRegEvento ?? Date.now()).toISOString(), cancelamento_protocolo: r.protocolo,
    cancelamento_justificativa: JUSTIFICATIVA, cancelamento_xml: proc, updated_at: new Date().toISOString(),
  }).eq('id', idNormal).eq('status', 'autorizada');
  if (e1) throw new Error(`CANCELADA na SEFAZ, mas falhou ao gravar: ${e1.message}`);
  // XML/PDF podem ter subido na tentativa que falhou (20/12): remove antes, porque o upload não sobrescreve.
  await admin.storage.from('fiscal-documentos').remove([`${cont.store_id}/${b.chave}.xml`, `${cont.store_id}/${b.chave}.pdf`]);
  const s = await salvarNotaAutorizada({
    storeId: cont.store_id, modelo: '65', chave: b.chave, numero: cont.numero, serie: cont.serie, xmlAssinado: cont.xml_contingencia,
    protocoloXmlBruto: sb.xmlBruto, protocolo: sb.protocolo, valorTotalComTaxa: 0,
    notaBase: { store_id: cont.store_id, order_id: cont.order_id, table_id: cont.table_id, modelo: '65', ambiente: 'producao' },
    itensValidos: itens ?? [], notaIdExistente: idCont,
  });
  if (!s.notaId) throw new Error('CANCELADA na SEFAZ, mas a nota que fica não foi gravada como autorizada: acertar à mão antes de qualquer reemissão');
  console.log(`banco: ${normal.numero}/${normal.serie} cancelada, ${cont.numero}/${cont.serie} autorizada, ${itens?.length ?? 0} itens religados ${s.motivoPosAutorizacao ?? ''}`);
  console.log('FALTA NO OMIE: trocar o cupom da nota cancelada pelo da nota que ficou.');
}

const [modo, ...resto] = process.argv.slice(2);
const pos = resto.filter((x) => !x.startsWith('--'));
const enviar = resto.find((x) => x.startsWith('--enviar='))?.slice('--enviar='.length) ?? null;
(modo === 'homologacao' && pos[0] ? homologacao(pos[0], resto.includes('--mesma-ordem'))
  : modo === 'producao' && pos.length === 2 ? producao(pos[0], pos[1], enviar)
    : Promise.reject(new Error('uso: homologacao <loja> [--mesma-ordem] | producao <id normal> <id contingência> [--enviar=<8 dígitos>]'))
).catch((e) => { console.error('ERRO:', e.message); process.exit(1); });
