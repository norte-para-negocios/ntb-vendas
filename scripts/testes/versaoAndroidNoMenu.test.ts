// rodar com: npx tsx scripts/testes/versaoAndroidNoMenu.test.ts
// 01/12/2026: no Android o rodapé do menu mostra a versão e "procurar atualização" (antes só no Windows). O botão do
// menu aparece quando a ponte tem version + checkForUpdate; no Android a checagem mostra o aviso na hora, mesmo adiado.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const ler = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const ponte = ler('mobile/webapp/app/NtbBridgeInit.tsx');
const aviso = ler('mobile/webapp/app/NtbUpdateBanner.tsx');
const menu = ler('components/modules/StoreModule.tsx');
assert.match(ponte, /checkForUpdate:\s*procurarAtualizacaoAgora/, 'a ponte do Android expõe checkForUpdate');
assert.match(ponte, /version:\s*document\.querySelector\('meta\[name="ntb-app-version"\]'\)/, 'versão vem do meta do build');
assert.equal((menu.match(/window\.electronApp\?\.version && window\.electronApp\?\.checkForUpdate/g) || []).length, 2, 'menu do celular e barra lateral mostram versão quando há checkForUpdate');
assert.match(aviso, /export async function procurarAtualizacaoAgora/);
assert.match(aviso, /dispatchEvent\(new CustomEvent\(EVENTO_PROCURAR/, 'achou versão: avisa o banner');
assert.match(aviso, /addEventListener\(EVENTO_PROCURAR[\s\S]{0,40}\)|window\.addEventListener\(EVENTO_PROCURAR, aoProcurar\)/);
assert.match(aviso, /localStorage\.removeItem\(CHAVE_ADIADA\)[\s\S]{0,80}setAdiada\(null\)/, 'procurar pelo menu ignora o "Atualizar depois" de hoje');
assert.match(aviso, /empacotado: true/, 'mesmo formato do Windows (senão o menu diz "modo de desenvolvimento")');
console.log('versaoAndroidNoMenu: ok');
