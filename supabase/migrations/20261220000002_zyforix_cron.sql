-- Run the API's background jobs every 2 minutes (withdrawal reconciliation, daily prizes,
-- league week closing, housekeeping). The function URL and the jobs token are read from
-- Supabase Vault at run time, so no secret is stored in this migration:
--   select vault.create_secret('https://<ref>.supabase.co/functions/v1/api', 'zyforix_api_url');
--   select vault.create_secret('<same value as the JOBS_TOKEN / ADMIN_TOKEN function secret>', 'zyforix_jobs_token');
CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net;

CREATE OR REPLACE FUNCTION public.zyforix_run_jobs() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  api text := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'zyforix_api_url' LIMIT 1);
  tok text := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'zyforix_jobs_token' LIMIT 1);
BEGIN
  IF api IS NULL OR tok IS NULL THEN
    RAISE NOTICE 'zyforix jobs: vault secrets zyforix_api_url / zyforix_jobs_token not set yet';
    RETURN;
  END IF;
  PERFORM net.http_post(
    url := api || '/api/jobs/run',
    headers := jsonb_build_object('Content-Type', 'application/json', 'X-Jobs-Token', tok),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000);
END $$;
REVOKE ALL ON FUNCTION public.zyforix_run_jobs() FROM PUBLIC, anon, authenticated;

SELECT cron.unschedule('zyforix-jobs') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'zyforix-jobs');
SELECT cron.schedule('zyforix-jobs', '*/2 * * * *', 'SELECT public.zyforix_run_jobs()');
