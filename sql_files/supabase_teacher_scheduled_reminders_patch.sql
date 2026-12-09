BEGIN;

-- Jalankan setelah supabase_teacher_schedule_patch.sql.
ALTER TABLE public.teacher_registrations ALTER COLUMN wa_opt_in SET DEFAULT false;
GRANT INSERT ON public.teacher_wa_reminders TO anon, authenticated;

CREATE TABLE IF NOT EXISTS public.teacher_wa_reminder_deliveries (
    class_id BIGINT NOT NULL REFERENCES public.teacher_classes(id) ON DELETE CASCADE,
    start_at TIMESTAMPTZ NOT NULL,
    phone TEXT NOT NULL,
    minutes_before INTEGER NOT NULL CHECK (minutes_before IN (1440, 120)),
    claimed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    accepted_at TIMESTAMPTZ,
    PRIMARY KEY (class_id, start_at, phone, minutes_before)
);

ALTER TABLE public.teacher_wa_reminder_deliveries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.teacher_wa_reminder_deliveries FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.teacher_wa_reminder_deliveries TO service_role;

-- Satu penerima per nomor, termasuk jika nomor itu ada di kedua formulir.
CREATE OR REPLACE VIEW public.teacher_wa_reminders_due
WITH (security_invoker = true) AS
WITH recipients AS (
    SELECT class_id, phone FROM public.teacher_wa_reminders
    UNION ALL
    SELECT class_id, phone FROM public.teacher_registrations WHERE wa_opt_in IS TRUE
), normalized AS (
    SELECT class_id,
        CASE
            WHEN digits LIKE '0%' THEN '62' || substring(digits FROM 2)
            WHEN digits LIKE '8%' THEN '62' || digits
            ELSE digits
        END AS phone
    FROM recipients
    CROSS JOIN LATERAL (SELECT regexp_replace(phone, '[^0-9]', '', 'g') AS digits) AS cleaned
    WHERE class_id IS NOT NULL
)
SELECT DISTINCT
    classes.id AS class_id, classes.title, classes.start_at, classes.platform,
    classes.meeting_url, normalized.phone, timing.minutes_before
FROM public.teacher_classes AS classes
JOIN normalized ON normalized.class_id = classes.id
CROSS JOIN (VALUES (1440), (120)) AS timing(minutes_before)
WHERE normalized.phone ~ '^[1-9][0-9]{9,14}$'
  AND classes.start_at > now() + make_interval(mins => timing.minutes_before - 15)
  AND classes.start_at <= now() + make_interval(mins => timing.minutes_before)
  AND NOT EXISTS (
      SELECT 1 FROM public.teacher_wa_reminder_deliveries AS delivery
      WHERE delivery.class_id = classes.id
        AND delivery.start_at = classes.start_at
        AND delivery.phone = normalized.phone
        AND delivery.minutes_before = timing.minutes_before
  );

REVOKE ALL ON public.teacher_wa_reminders_due FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.teacher_wa_reminders_due TO service_role;
GRANT SELECT ON public.teacher_classes, public.teacher_registrations,
    public.teacher_wa_reminders TO service_role;

COMMIT;
