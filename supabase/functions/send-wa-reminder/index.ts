import { createClient } from 'npm:@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

// Fungsi pembantu untuk mengirim pesan ke API Fonnte
async function sendViaFonnte(phone: string, message: string, token: string) {
  const formData = new FormData();
  formData.append('target', phone);
  formData.append('message', message);
  formData.append('countryCode', '62');

  const response = await fetch('https://api.fonnte.com/send', {
    method: 'POST',
    headers: {
      Authorization: token,
    },
    body: formData,
  });

  const result = await response.json();
  if (!response.ok || result.status === false) {
    throw new Error(result.reason || 'Gagal mengirim pesan lewat Fonnte');
  }
  return result;
}

Deno.serve(async (req) => {
  // Wajib ada supaya browser (mentoring.html) boleh memanggil function ini
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const { reminder_id, recipient_name, phone, class_title, schedule_text, location } =
      await req.json();

    if (!phone || !class_title) {
      return new Response(
        JSON.stringify({ error: 'Nomor WhatsApp dan judul kelas wajib diisi.' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Susun isi pesan konfirmasi WhatsApp di server (lebih aman daripada dikirim dari browser)
    const message = [
      `Halo ${recipient_name || 'Orang Tua/Wali'}! 👋`,
      '',
      `Pengingat WhatsApp untuk *TEACHER CLASS — ${class_title}* sudah aktif.`,
      schedule_text ? `🗓️ Jadwal: ${schedule_text}` : '',
      location ? `📍 Lokasi: ${location}` : '',
      '',
      'Kami akan mengirimkan pengingat otomatis kembali pada H-1 dan 2 jam sebelum kelas dimulai.',
      'Terima kasih! — Tim Hey Youth! 💙',
    ]
      .filter(Boolean)
      .join('\n');

    const fonnteToken = Deno.env.get('FONNTE_TOKEN');
    let mode = 'dry_run';
    let providerResponse: unknown = null;

    if (fonnteToken) {
      // Kalau FONNTE_TOKEN sudah diisi di Supabase Secrets, kirim WA beneran
      providerResponse = await sendViaFonnte(phone, message, fonnteToken);
      mode = 'fonnte';
    } else {
      // Kalau belum punya token Fonnte, catat di log server dulu (mode simulasi)
      console.log('[DRY RUN WA]', { phone, message });
    }

    // Catat waktu pengiriman konfirmasi instan ke tabel teacher_wa_reminders
    if (reminder_id) {
      const supabaseAdmin = createClient(
        Deno.env.get('SUPABASE_URL') ?? '',
        Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
      );
      await supabaseAdmin
        .from('teacher_wa_reminders')
        .update({ instant_sent_at: new Date().toISOString() })
        .eq('id', reminder_id);
    }

    return new Response(
      JSON.stringify({ ok: true, mode, providerResponse }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch (err) {
    return new Response(
      JSON.stringify({ error: err instanceof Error ? err.message : 'Server error' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});