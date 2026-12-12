import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const supabaseUrl  = Deno.env.get('SUPABASE_URL')!
const supabaseKey  = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const appUrl       = Deno.env.get('APP_URL') ?? 'https://remember-me-journal.vercel.app'

Deno.serve(async () => {
  const supabase = createClient(supabaseUrl, supabaseKey)

  // Get current hour in UTC — you can offset for a timezone if needed
  const now = new Date()
  const currentTime = `${String(now.getUTCHours()).padStart(2,'0')}:${String(now.getUTCMinutes()).padStart(2,'0')}`
  // Match reminders within the current hour (HH:00 - HH:59)
  const currentHour = String(now.getUTCHours()).padStart(2,'0')

  // Find all users with a reminder set for this hour
  const { data: profiles, error } = await supabase
    .from('user_profiles')
    .select('id, email, display_name, reminder_time')
    .like('reminder_time', `${currentHour}:%`)
    .not('reminder_time', 'is', null)

  if (error) {
    console.error('Error fetching profiles:', error)
    return new Response(JSON.stringify({ error: error.message }), { status: 500 })
  }

  if (!profiles || profiles.length === 0) {
    return new Response(JSON.stringify({ sent: 0 }), { status: 200 })
  }

  let sent = 0
  for (const profile of profiles) {
    const name = profile.display_name ?? 'there'
    // Send email via Supabase Auth admin
    const { error: emailError } = await supabase.auth.admin.generateLink({
      type: 'magiclink',
      email: profile.email,
    })

    // Use Supabase's built-in email instead
    const res = await fetch(`${supabaseUrl}/functions/v1/send-email`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${supabaseKey}`,
      },
      body: JSON.stringify({
        to: profile.email,
        subject: 'Time to write ✿',
        html: `
          <div style="font-family: sans-serif; max-width: 480px; margin: 0 auto; padding: 32px 24px; background: #FFFDD0; border-radius: 16px;">
            <h2 style="color: #4A3F4A; font-size: 22px; margin-bottom: 8px;">Hey ${name} ✿</h2>
            <p style="color: #4A3F4A; font-size: 16px; line-height: 1.6; margin-bottom: 24px;">
              Time to write in your journal 🌸<br>
              <span style="color: #9A8A9A; font-size: 14px;">A few minutes of reflection can make the whole day feel different.</span>
            </p>
            <a href="${appUrl}" style="display: inline-block; background: #8AB49A; color: white; text-decoration: none; padding: 12px 28px; border-radius: 24px; font-size: 15px; font-weight: 600;">
              Open Remember Me →
            </a>
            <p style="color: #9A8A9A; font-size: 12px; margin-top: 24px;">
              To stop these reminders, open the app → You tab → Daily reminder → clear the time.
            </p>
          </div>
        `
      })
    })

    if (res.ok) sent++
  }

  return new Response(JSON.stringify({ sent, total: profiles.length }), { status: 200 })
})
