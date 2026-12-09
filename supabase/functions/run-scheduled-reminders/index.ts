import { timingSafeEqual } from 'node:crypto';
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2.112.3';

type Reminder = {
  class_id: number;
  title: string;
  start_at: string;
  platform: string;
  meeting_url: string | null;
  phone: string;
  minutes_before: 1440 | 120;
};

const formatter = new Intl.DateTimeFormat('id-ID', {
  dateStyle: 'full',
  timeStyle: 'short',
  timeZone: 'Asia/Jakarta',
});

function authorized(req: Request) {
  const expected = Deno.env.get('TEACHER_REMINDERS_CRON_SECRET');
  const supplied = req.headers.get('x-cron-secret');
  if (!expected || expected.length < 32 || !supplied) return false;

  const encoder = new TextEncoder();
  const left = encoder.encode(expected);
  const right = encoder.encode(supplied);
  return left.length === right.length && timingSafeEqual(left, right);
}

async function sendReminder(db: SupabaseClient, reminder: Reminder, token: string) {
  const key = {
    class_id: reminder.class_id,
    start_at: reminder.start_at,
    phone: reminder.phone,
    minutes_before: reminder.minutes_before,
  };
  const deliveries = db.from('teacher_wa_reminder_deliveries');
  const { data: claim, error: claimError } = await deliveries
    .upsert(key, {
      onConflict: 'class_id,start_at,phone,minutes_before',
      ignoreDuplicates: true,
    })
    .select('class_id');

  if (claimError) throw new Error('claim_failed');
  if (!claim?.length) return 'skipped' as const;

  const label = reminder.minutes_before === 1440 ? '1 hari' : '2 jam';
  const form = new FormData();
  form.set('target', reminder.phone);
  form.set('countryCode', '62');
  form.set('message', [
    'Halo Bapak/Ibu! 👋',
    `Pengingat ${label} sebelum *Teacher Class — ${reminder.title}*.`,
    `Jadwal: ${formatter.format(new Date(reminder.start_at))} WIB`,
    `Lokasi: ${reminder.meeting_url || reminder.platform}`,
    'Sampai jumpa! — Tim Hey Youth!',
  ].join('\n'));

  const response = await fetch('https://api.fonnte.com/send', {
    method: 'POST',
    headers: { Authorization: token },
    body: form,
    signal: AbortSignal.timeout(5000),
  });
  const result = await response.json();

  if (result.status === false && response.status < 500) {
    // Fonnte menolak pesan secara eksplisit. Lepas klaim agar bisa dicoba lagi.
    const { error } = await deliveries.delete().match(key);
    if (error) throw new Error('release_failed');
    throw new Error('fonnte_rejected');
  }

  // Jika status tidak jelas, simpan klaim agar percobaan kedua tidak menduplikasi pesan.
  if (!response.ok || result.status !== true) throw new Error('fonnte_unconfirmed');

  const { error } = await deliveries.update({ accepted_at: new Date().toISOString() }).match(key);
  if (error) throw new Error('accepted_status_failed');
  return 'accepted' as const;
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return Response.json({ error: 'method_not_allowed' }, { status: 405 });
  if (!authorized(req)) return Response.json({ error: 'unauthorized' }, { status: 401 });

  try {
    const url = Deno.env.get('SUPABASE_URL');
    const secretKeys = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}');
    const serviceKey = secretKeys.default || Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!url || !serviceKey) throw new Error('database_configuration_missing');

    const live = Deno.env.get('TEACHER_REMINDERS_LIVE') === 'true';
    const token = Deno.env.get('FONNTE_TOKEN');
    if (live && !token) throw new Error('fonnte_token_missing');

    const db = createClient(url, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data, count, error } = await db.from('teacher_wa_reminders_due')
      .select('*', { count: 'exact' })
      .order('start_at').order('class_id').order('phone')
      .limit(100)
      .returns<Reminder[]>();

    if (error) {
      console.error('Could not read due reminders', error.code);
      return Response.json({ error: 'due_reminders_query_failed' }, { status: 500 });
    }

    const due = count ?? data.length;
    if (!live || !token) return Response.json({ mode: 'dry_run', due });

    const summary = { mode: 'live', due, accepted: 0, skipped: 0, failed: 0, remaining: due - data.length };
    for (let offset = 0; offset < data.length; offset += 10) {
      await Promise.all(data.slice(offset, offset + 10).map(async (reminder) => {
        try {
          const result = await sendReminder(db, reminder, token);
          summary[result]++;
        } catch (error) {
          summary.failed++;
          console.error('Scheduled WhatsApp reminder failed', {
            classId: reminder.class_id,
            minutesBefore: reminder.minutes_before,
            reason: error instanceof Error ? error.name === 'Error' ? error.message : error.name : 'unknown',
          });
        }
      }));
    }

    return Response.json(summary, { status: summary.failed || summary.remaining ? 502 : 200 });
  } catch (error) {
    console.error('Scheduled reminder run failed', error instanceof Error ? error.name : 'unknown');
    return Response.json({ error: 'scheduled_reminder_run_failed' }, { status: 500 });
  }
});
