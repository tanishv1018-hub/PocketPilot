const callbackKeys = ['code', 'error', 'error_code', 'error_description'];

export function readCloudConfig(project, key) {
  if (!/^sb_publishable_[A-Za-z0-9_-]+$/.test(key) || !/^https:\/\/[A-Za-z0-9.-]+(?::\d+)?\/?$/.test(project)) return null;
  try {
    return { project: new URL(project).origin, key };
  } catch {
    return null;
  }
}

export async function accountFetch(input, init) {
  const url = new URL(typeof input === 'string' ? input : input.url ?? input.href);
  const options = { ...init, cache: 'no-store' };
  if (url.pathname !== '/auth/v1/token' || url.searchParams.get('grant_type') !== 'refresh_token' ||
      options.signal) return fetch(input, options);

  // The SDK treats aborted refresh fetches as retryable and retains the saved session.
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    return await fetch(input, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
}

export function readAuthCallback(href) {
  const url = new URL(href);
  const fragment = new URLSearchParams(url.hash.slice(1));
  const get = (key) => url.searchParams.get(key) || fragment.get(key);
  const failure = get('error_code') || get('error') || (get('error_description') ? 'provider_error' : null);
  const code = get('code');
  if (code || failure) {
    for (const key of callbackKeys) url.searchParams.delete(key);
    if (callbackKeys.some((key) => fragment.has(key))) {
      for (const key of callbackKeys) fragment.delete(key);
      url.hash = fragment.toString();
    }
  }
  return { code, failure, cleanURL: url.href, pending: Boolean(code || failure) };
}

export function callbackError(code, message) {
  if (code === 'pkce_code_verifier_not_found' || code === 'bad_code_verifier') {
    return 'This sign-in link belongs to a different browser session or site address. Start sign-in again in this browser and return to the same address.';
  }
  if (code === 'flow_state_expired' || code === 'flow_state_not_found' || code === 'otp_expired') {
    return 'This sign-in link has expired or was already used. Sign in again or request a new email link.';
  }
  if (code === 'access_denied') return 'Sign-in was canceled or access was denied. Try again if you want to connect your account.';
  return message || 'The provider could not complete sign-in. Start sign-in again or request a new email link.';
}

export async function initializeAuth(auth, callback) {
  if (callback.failure) throw new Error(callbackError(callback.failure));
  const result = callback.code
    ? await auth.exchangeCodeForSession(callback.code)
    : await auth.getSession();
  if (result.error) throw new Error(callbackError(result.error.code, result.error.message));
  const session = result.data?.session ?? null;
  if (callback.code && !session?.user) throw new Error('Sign-in returned no session. Start sign-in again.');
  return { session, event: result.data?.redirectType?.toLowerCase() === 'password_recovery' ? 'PASSWORD_RECOVERY' :
    callback.code ? 'SIGNED_IN' : 'INITIAL_SESSION' };
}
