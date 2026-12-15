import { RequestError } from './input.js';

export async function githubIdentity(code, redirectUri, config) {
  const { clientId, clientSecret, fetcher = fetch } = config;
  if (!clientId || !clientSecret) throw new RequestError(503, 'GitHub login is unavailable.');
  if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{8,256}$/.test(code) ||
      typeof redirectUri !== 'string' || redirectUri !== config.redirectUri) {
    throw new RequestError(400, 'Invalid GitHub authorization.');
  }
  let tokenResponse;
  try {
    tokenResponse = await fetcher('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, code, redirect_uri: redirectUri }),
      signal: AbortSignal.timeout(10000)
    });
  } catch {
    throw new RequestError(502, 'GitHub could not complete login.');
  }
  if (!tokenResponse.ok) throw new RequestError(502, 'GitHub could not complete login.');
  let tokenData;
  try {
    tokenData = await tokenResponse.json();
  } catch {
    throw new RequestError(502, 'GitHub could not complete login.');
  }
  if (!tokenData.access_token || tokenData.error) {
    throw new RequestError(400, 'GitHub rejected the authorization code.');
  }
  const headers = {
    accept: 'application/vnd.github+json',
    authorization: 'Bearer ' + tokenData.access_token,
    'user-agent': 'Junlis-Arcade'
  };
  let userResponse, emailResponse;
  try {
    [userResponse, emailResponse] = await Promise.all([
      fetcher('https://api.github.com/user', { headers, signal: AbortSignal.timeout(10000) }),
      fetcher('https://api.github.com/user/emails', { headers, signal: AbortSignal.timeout(10000) })
    ]);
  } catch {
    throw new RequestError(502, 'GitHub profile lookup failed.');
  }
  if (!userResponse.ok || !emailResponse.ok) {
    throw new RequestError(502, 'GitHub profile lookup failed.');
  }
  let profile, emails;
  try {
    [profile, emails] = await Promise.all([userResponse.json(), emailResponse.json()]);
  } catch {
    throw new RequestError(502, 'GitHub profile lookup failed.');
  }
  const primary = Array.isArray(emails) && emails.find((item) => item.primary && item.verified);
  if (!primary || typeof primary.email !== 'string') {
    throw new RequestError(403, 'Verify your primary GitHub email before signing in.');
  }
  if (!Number.isSafeInteger(profile.id) || typeof profile.login !== 'string') {
    throw new RequestError(502, 'GitHub returned an invalid profile.');
  }
  return {
    githubId: String(profile.id),
    email: primary.email.trim().toLowerCase(),
    login: profile.login
  };
}
