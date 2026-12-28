-- Scheduled jobs for leadership feedback. Deliberately no email job: nothing
-- calls the mailer (/api/feedback/cron) until email is turned on by hand —
-- see the README, "Turning on email".

create extension if not exists pg_cron;

-- Opens due rounds and scrambles closed ones, whether or not the site is up.
select cron.schedule('feedback-tick', '*/5 * * * *', $$ select public.feedback_tick(); $$);

-- Rewrites the feedback tables' files so dead row versions left behind by
-- scrambling (which still carry the original xmin) don't linger on disk.
select cron.schedule(
  'feedback-vacuum',
  '30 8 * * *',
  $$ vacuum full public.feedback_responses, public.feedback_assignments; $$
);
