-- Run this in Supabase SQL Editor to add new columns
alter table journal_entries add column if not exists subject text default '';
alter table journal_entries add column if not exists is_favorite boolean default false;
alter table journal_entries add column if not exists collection_id uuid;

-- Add reminder_time column to user_profiles
alter table user_profiles add column if not exists reminder_time text;

-- Schedule the reminder function to run every hour
-- (Run this after deploying the edge function)
select cron.schedule(
  'send-reminders-hourly',
  '0 * * * *',
  $$
  select net.http_post(
    url := current_setting('app.supabase_url') || '/functions/v1/send-reminders',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || current_setting('app.service_role_key')
    ),
    body := '{}'::jsonb
  )
  $$
);
