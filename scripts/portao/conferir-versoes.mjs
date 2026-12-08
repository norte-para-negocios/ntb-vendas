#!/usr/bin/env node
// Confere o arquivo de versões em loja usado na PUBLICAÇÃO de uma migration (achado 3 da revisão do portão).
//   node scripts/portao/conferir-versoes.mjs <arquivo.json> [--max-horas 24]
// O arquivo vale só se for um objeto { geradoEm: ISO-8601, fonte: "app_instances", versoes: [...] } com geradoEm de no máximo 24 h
// (e não no futuro) e pelo menos uma versão. fonte "simulada" (o arquivo de exemplo do repositório) NUNCA vale na publicação.
// Gere o arquivo de verdade com scripts/portao/exportar-versoes-em-loja.sh. Sai 0 = vale, 1 = não vale, 2 = uso errado.
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const FONTES_REAIS = ['app_instances'];

/** Devolve a lista de problemas (vazia = vale). `agora` e `maxHoras` entram para o teste fixar o relógio. */
export function validarArquivoVersoes(conteudo, { agora = new Date(), maxHoras = 24 } = {}) {
  const p = [];
  if (!conteudo || typeof conteudo !== 'object' || Array.isArray(conteudo)) {
    return ['formato antigo (lista solta): falta { geradoEm, fonte, versoes }. Gere com scripts/portao/exportar-versoes-em-loja.sh'];
  }
  if (!FONTES_REAIS.includes(conteudo.fonte)) {
    p.push(conteudo.fonte === 'simulada'
      ? 'fonte "simulada": é só um exemplo, não vale para publicar. Gere a lista de verdade (scripts/portao/exportar-versoes-em-loja.sh)'
      : `fonte ausente ou desconhecida (${JSON.stringify(conteudo.fonte)}); esperado "app_instances"`);
  }
  const t = Date.parse(conteudo.geradoEm);
  if (!conteudo.geradoEm || !Number.isFinite(t)) p.push('geradoEm ausente ou ilegível');
  else {
    const horas = (agora.getTime() - t) / 3600e3;
    if (horas < -0.1) p.push(`geradoEm no futuro (${conteudo.geradoEm})`);
    else if (horas > maxHoras) p.push(`lista velha: gerada há ${Math.floor(horas)} h (máximo ${maxHoras} h). Gere de novo`);
  }
  if (!Array.isArray(conteudo.versoes) || conteudo.versoes.length === 0) p.push('sem nenhuma versão em loja (versoes vazio): uma lista vazia aprovaria qualquer migration');
  else if (conteudo.versoes.some((v) => !String(v?.app_version ?? v?.versao ?? '').trim())) p.push('há linha sem versão');
  return p;
}

function principal() {
  const args = process.argv.slice(2);
  const arq = args.find((a) => !a.startsWith('--'));
  const i = args.indexOf('--max-horas');
  const maxHoras = i >= 0 ? Number(args[i + 1]) : 24;
  if (!arq || !Number.isFinite(maxHoras) || maxHoras <= 0) { console.error('uso: conferir-versoes.mjs <arquivo.json> [--max-horas N]'); process.exit(2); }
  if (!existsSync(resolve(arq))) { console.error(`lista de versões em loja não existe: ${arq}`); process.exit(1); }
  let c; try { c = JSON.parse(readFileSync(resolve(arq), 'utf8')); } catch (e) { console.error(`JSON inválido em ${arq}: ${e.message}`); process.exit(1); }
  const p = validarArquivoVersoes(c, { maxHoras });
  if (p.length) { for (const x of p) console.error(`  versões em loja: ${x}`); process.exit(1); }
  console.log(`  versões em loja: ok (${c.versoes.length} linha(s), fonte ${c.fonte}, gerada em ${c.geradoEm})`);
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) principal();
