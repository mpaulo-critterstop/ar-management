import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

// One-time OAuth callback to authorize the SEPARATE Bouncie app registered for Jeff (DoO) analytics.
// Same flow as Chisam's: visit ?start=1 → approve on Bouncie → redirected here → tokens shown to hand to Jeff.
// Credentials come from env (BOUNCIE_JEFF_CLIENT_ID / BOUNCIE_JEFF_CLIENT_SECRET) or are set below once registered.
const REDIRECT_URI = 'https://hub.critterstop.com/api/bouncie/oauth-callback-jeff';

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;

  // Jeff's separate analytics app credentials (set in env, or filled in once registered on the Developer Portal).
  const clientId = process.env.BOUNCIE_JEFF_CLIENT_ID || '';
  const clientSecret = process.env.BOUNCIE_JEFF_CLIENT_SECRET || '';

  if (sp.get('start') === '1') {
    if (!clientId) return NextResponse.json({ error: 'BOUNCIE_JEFF_CLIENT_ID not set yet' }, { status: 400 });
    const authUrl = `https://auth.bouncie.com/dialog/authorize?client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(REDIRECT_URI)}&response_type=code&state=jeff`;
    return NextResponse.redirect(authUrl);
  }

  const code = sp.get('code');
  if (!code) {
    return NextResponse.json({
      message: "Bouncie OAuth callback for Jeff's app.",
      howTo: 'Visit this same URL with ?start=1 to begin authorization. After approving you\'ll land back here and see the tokens.',
      authorizeUrl: clientId ? `${REDIRECT_URI}?start=1` : 'set the client id first',
    });
  }

  if (!clientId || !clientSecret) {
    return NextResponse.json({ error: 'client id/secret not set yet', code }, { status: 400 });
  }

  try {
    const res = await fetch('https://auth.bouncie.com/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, grant_type: 'authorization_code', code, redirect_uri: REDIRECT_URI }),
    });
    const tokens = await res.json().catch(() => null);
    if (!res.ok) return NextResponse.json({ error: 'token exchange failed', status: res.status, detail: tokens }, { status: 502 });

    return NextResponse.json({
      success: true,
      note: 'Copy these and give them to Jeff. The access_token expires in ~1 hour; use the refresh_token (with the Client ID + Secret) to get a new one via POST https://auth.bouncie.com/oauth/token.',
      access_token: tokens.access_token,
      refresh_token: tokens.refresh_token,
      expires_in: tokens.expires_in,
      token_type: tokens.token_type,
      apiBaseUrl: 'https://api.bouncie.dev/v1/',
    });
  } catch (e) {
    return NextResponse.json({ error: 'token exchange threw: ' + String(e) }, { status: 502 });
  }
}
