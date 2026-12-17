// Cenários de venda SEM desconto usados para provar que o XML da NFC-e não mudou com o ticket 03 (desconto-gerente, 15/12/2026).
// O arquivo xmlSemDesconto.golden.json foi gerado com o lib/fiscal/xml.ts de ANTES do desconto (commit 2047187).
import type { MontarXmlParams } from '../../../lib/fiscal/xml';

const emitente = {
  cnpj: '39912717000145', ie: '123456', razaoSocial: 'Loja Teste & Cia', logradouro: 'Rua A', numero: '10', bairro: 'Centro',
  municipio: 'Mata de Sao Joao', cMun: '2921005', uf: 'BA', cep: '48280000', cUF: 29,
  cstCsosnPadrao: '102', cstPisPadrao: '07', cstCofinsPadrao: '07', autXmlCnpj: '13937073000156', telefone: '7133334444',
};
const item = (cProd: string, xProd: string, qCom: number, vUnCom: number) => ({ cProd, xProd, ncm: '22030000', qCom, vUnCom });
const base = { modelo: '65' as const, ambiente: 'producao' as const, serie: 2, numero: 1334, emitente };
const taxa = { cProd: '90875', xProd: 'Taxa de Serviço (10%)', ncm: '00000000' };

export const CENARIOS: Record<string, MontarXmlParams> = {
  semPagamentos: { ...base, itens: [item('1', 'Cerveja', 2, 20)] },
  umPagamento: { ...base, itens: [item('1', 'Cerveja', 2, 20), item('2', 'Pastel', 1, 12.5)], pagamentos: [{ method: 'PIX', amount: 52.5 }] },
  variosPagamentos: { ...base, itens: [item('1', 'Cerveja', 3, 7.33), item('2', 'Pastel', 1, 12.5), item('3', 'Água', 2, 4)], pagamentos: [{ method: 'CASH', amount: 20 }, { method: 'CREDIT', amount: 22.49, brand: 'visa' }] },
  taxaRateada: { ...base, itens: [item('1', 'Cerveja', 3, 7.33), item('2', 'Pastel', 1, 12.5), item('3', 'Água', 2, 4)], pagamentos: [{ method: 'DEBIT', amount: 46.4, brand: 'elo' }] },
  taxaComoItem: { ...base, itens: [item('1', 'Cerveja', 3, 7.33), item('2', 'Pastel', 1, 12.5)], pagamentos: [{ method: 'PIX', amount: 37.0 }], taxaServico: taxa },
  cortesiaParcial: { ...base, itens: [item('1', 'Cerveja', 2, 20), item('2', 'Pastel', 1, 10)], pagamentos: [{ method: 'COURTESY', amount: 10 }, { method: 'CASH', amount: 40 }] },
  cortesiaTotal: { ...base, itens: [item('1', 'Cerveja', 1, 20)], pagamentos: [{ method: 'COURTESY', amount: 20 }] },
  voucher: { ...base, itens: [item('1', 'Cerveja', 2, 20)], pagamentos: [{ method: 'VOUCHER', amount: 15 }, { method: 'PIX', amount: 25 }] },
  homologacao: { ...base, ambiente: 'homologacao', itens: [item('1', 'Cerveja', 1, 20), item('2', 'Pastel', 1, 10)], pagamentos: [{ method: 'CASH', amount: 30 }] },
  contingencia: { ...base, tpEmis: 9, itens: [item('1', 'Cerveja', 1, 20)], pagamentos: [{ method: 'PIX', amount: 22 }] },
  nfeComDestinatario: { ...base, modelo: '55', destinatario: { cpfCnpj: '12345678909', nome: 'Fulano' }, itens: [item('1', 'Cerveja', 1, 20)], pagamentos: [{ method: 'PIX', amount: 20 }] },
  nfceComCpf: { ...base, destinatario: { cpfCnpj: '12345678909', nome: 'Consumidor' }, itens: [item('1', 'Cerveja', 1, 20)], pagamentos: [{ method: 'CASH', amount: 20 }] },
};

/** Tira o que muda a cada emissão (chave, cNF, DV, data/hora) para comparar o resto do XML byte a byte. */
export const normalizar = (xml: string): string => xml
  .replace(/NFe\d{44}/g, 'NFe<CHAVE>')
  .replace(/<cNF>\d+<\/cNF>/g, '<cNF>N</cNF>')
  .replace(/<cDV>\d<\/cDV>/g, '<cDV>D</cDV>')
  .replace(/<dhEmi>[^<]*<\/dhEmi>/g, '<dhEmi>H</dhEmi>')
  .replace(/<dhCont>[^<]*<\/dhCont>/g, '<dhCont>H</dhCont>');
