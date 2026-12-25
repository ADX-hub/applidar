-- Sync every 3 hours instead of once a day: 07:00, 10:00, 13:00 … 04:00 in India (01:30 UTC and every 3 hours after).
-- Same job name, so this replaces the daily schedule. 8 function calls a day per user; the free plan has 500,000 a month.
select cron.schedule('jobtrail-daily-sync', '30 1-22/3 * * *', 'select public.run_daily_sync()');
