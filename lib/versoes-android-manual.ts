// Lista MANUAL de versões do app Android por loja. Alternativa (fallback): vale só para a loja em que nenhum aparelho avisou a versão sozinho em app_instances (ticket 09).
// Regra: só entra aqui loja CONFIRMADA (olhando o aparelho ou o cliente avisando). Sem entrada = "a confirmar".
// Ao confirmar uma loja, adicione a linha com a data. Não inventar: na dúvida, deixe de fora.
export interface AndroidManual { versao: string; confirmadoEm: string }

// Última versão do Android publicada (feed ntb-vendas-android). Atualizar a cada release do Android.
export const ANDROID_MAIS_NOVA = '1.0.54';

// Piso conhecido do Windows (release 01/12/2026). A página usa o maior entre este e o que os computadores informam.
export const WINDOWS_PISO_CONHECIDO = '1.2.121';

// Chave = slug da loja. Vazio de propósito: nenhuma loja foi confirmada por aparelho ainda.
export const ANDROID_MANUAL: Record<string, AndroidManual> = {};
