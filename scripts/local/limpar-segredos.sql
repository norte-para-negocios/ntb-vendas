-- Roda só na cópia local, logo depois do restore: zera tudo que daria acesso a sistemas externos ou a contas reais.
-- Cada bloco é independente e idempotente. O que NÃO muda: vendas, pedidos, clientes e notas (dado real, fica só no Mac).

-- Certificado digital e CSC/CSCID (a emissão fiscal fica sem credencial).
delete from public.store_fiscal_certificate_secrets;
delete from public.store_fiscal_certificates;
delete from public.store_fiscal_config_secrets;

-- Chaves do Omie direto, e URL + chave do ERP (store_ntb_estoque_secrets).
delete from public.store_omie_secrets;
delete from public.store_ntb_estoque_secrets;

-- Fiscal sempre em homologação e emissor desligado em todas as lojas.
update public.store_fiscal_config set ambiente = 'homologacao', modelo_emissao_automatica = 'nenhuma';

-- Push: assinaturas de aparelhos reais (as chaves VAPID são variáveis de ambiente e ficam vazias no .env.local).
delete from public.push_subscriptions;

-- Tabelas do Realtime da produção que vivem no schema public: guardam o segredo JWT e a conexão ao banco real.
-- O Realtime local cria o próprio tenant (schema _realtime).
truncate public.tenants, public.extensions;

-- Sessões e convites reais (tokens ainda válidos na produção): nada disso vale na cópia.
delete from public.sessoes_app;
delete from public.store_user_invites;

-- Destinos do relatório de auditoria (WhatsApp) e Evolution: são variáveis de ambiente (AUDIT_*), vazias no .env.local.
-- Garantia extra: nenhuma loja guarda destino de relatório no config.
update public.stores set config = config - 'audit_report_destinos' - 'relatorio_auditoria_destinos' - 'whatsapp_destinos';

-- Contas reais: senhas trocadas por valores aleatórios (só valem os logins de teste, criados depois).
update public.store_users set password = md5(random()::text || clock_timestamp()::text || id::text), login_attempts = 0, login_locked_until = null,
  staff_login_attempts = 0, staff_login_locked_until = null;
update public.system_admins set password = md5(random()::text || clock_timestamp()::text || id::text), login_attempts = 0, login_locked_until = null;
update public.universal_users set password = md5(random()::text || clock_timestamp()::text || id::text), login_attempts = 0, login_locked_until = null;
