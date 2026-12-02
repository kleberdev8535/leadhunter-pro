-- Automações não adiam mensagens por horário comercial, a menos que a opção seja ligada no editor.
-- Desliga a opção nas automações e versões criadas com o padrão antigo (ligado). Só altera essa chave do JSON.
UPDATE "Automation" SET "settings" = jsonb_set(COALESCE("settings", '{}'::jsonb), '{respectBusinessHours}', 'false'::jsonb);
UPDATE "AutomationVersion" SET "settings" = jsonb_set(COALESCE("settings", '{}'::jsonb), '{respectBusinessHours}', 'false'::jsonb);
