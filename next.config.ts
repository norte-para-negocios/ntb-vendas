import { lstatSync } from "node:fs";
import path from "node:path";
import type { NextConfig } from "next";

const USE_MOCK = process.env.USE_MOCK === "true";

// Worktree usa node_modules como atalho para o do projeto principal, e o Turbopack recusa atalho que sai da raiz: a raiz passa a
// ser a pasta que contém os dois. No servidor e no projeto principal node_modules é pasta de verdade e nada muda.
const nodeModulesEhAtalho = lstatSync(path.join(__dirname, "node_modules"), { throwIfNoEntry: false })?.isSymbolicLink() ?? false;

const nextConfig: NextConfig = {
  // pdfkit (dependência de nfe-danfe-pdf, ver lib/fiscal/pdf.ts) carrega
  // arquivos .afm de fonte via fs.readFileSync em runtime, não import — o
  // Turbopack reescreve esse caminho pra um placeholder ("/ROOT/...") que
  // não existe de verdade, mesmo com o arquivo fisicamente presente em
  // node_modules (confirmado: ENOENT em produção, arquivo existe no disco).
  // Marcar como pacote externo faz o Next NUNCA tentar rastrear/reescrever
  // esses caminhos — vira um require() normal do Node, que resolve certo.
  serverExternalPackages: ["pdfkit", "nfe-danfe-pdf"],
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "res.cloudinary.com", pathname: "/dmxucnk9a/**" },
      { protocol: "https", hostname: "placehold.co" },
      // Storage do proprio Supabase do projeto: pelo menos um produto real
      // (loja "Japanese") tem imagem enviada direto pra la, sem passar pelo
      // Cloudinary. Sem isso next/image derruba a tela inteira de qualquer
      // pagina que renderize esse produto.
      { protocol: "https", hostname: "giiwtnddasminjxweohr.supabase.co", pathname: "/storage/v1/object/public/**" },
    ],
  },
  ...((USE_MOCK || nodeModulesEhAtalho) && {
    turbopack: {
      ...(nodeModulesEhAtalho && { root: path.resolve(__dirname, "../..") }),
      ...(USE_MOCK && {
        resolveAlias: {
          "@/lib/api": "./lib/api-mock",
          "@/lib/supabaseClient": "./lib/supabase-mock",
        },
      }),
    },
  }),
};

export default nextConfig;
