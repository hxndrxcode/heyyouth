-- Isi dua secret di Vault sebelum menjalankan file ini:
-- teacher_reminders_project_url  = https://PROJECT_REF.supabase.co
-- teacher_reminders_cron_secret  = nilai TEACHER_REMINDERS_CRON_SECRET di Edge Function
CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM vault.decrypted_secrets
        WHERE name = 'teacher_reminders_project_url'
          AND decrypted_secret ~ '^https://[a-z0-9]+[.]supabase[.]co/?$'
    ) OR NOT EXISTS (
        SELECT 1 FROM vault.decrypted_secrets
        WHERE name = 'teacher_reminders_cron_secret' AND length(decrypted_secret) >= 32
    ) THEN
        RAISE EXCEPTION 'Isi URL project dan secret cron di Vault dulu.';
    END IF;
END;
$$;

SELECT cron.schedule(
    'teacher-class-wa-reminders',
    '*/15 * * * *',
    $job$
    SELECT net.http_post(
        url := (
            SELECT rtrim(decrypted_secret, '/') FROM vault.decrypted_secrets
            WHERE name = 'teacher_reminders_project_url'
        ) || '/functions/v1/run-scheduled-reminders',
        headers := jsonb_build_object(
            'Content-Type', 'application/json',
            'x-cron-secret', (
                SELECT decrypted_secret FROM vault.decrypted_secrets
                WHERE name = 'teacher_reminders_cron_secret'
            )
        ),
        body := '{}'::jsonb,
        timeout_milliseconds := 120000
    );
    $job$
);
