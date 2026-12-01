import { attachCloud, importGuestLedger, refreshCloudAccount, selectCloudAccount, selectCloudProfile } from './app.js';
import { accountKey, readAccount, syncAccount } from './cloud-sync.js';
import { cleanName, nameInitials, profileName, profileOfferKey, signupProfile } from './profile.js';
import { accountFetch, initializeAuth, readAuthCallback, readCloudConfig } from './auth-bootstrap.js';

const project = document.querySelector('meta[name="pocketpilot-supabase-url"]')?.content ?? '';
const key = document.querySelector('meta[name="pocketpilot-supabase-key"]')?.content ?? '';
const config = readCloudConfig(project, key);
const byId = (id) => document.getElementById(id);
const authCallback = readAuthCallback(location.href);
let client;
try {
  if (config) client = globalThis.supabase?.createClient(config.project, config.key, {
    auth: { flowType: 'pkce', persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
    global: { fetch: accountFetch },
  });
} catch { /* Keep the account dialog available if initialization fails. */ }
const auth = client?.auth;
const dialog = byId('accountDialog');
const form = byId('authForm');
const status = byId('syncStatus');
const feedback = byId('authFeedback');
const callback = new URL('./', location.href).href;
let user = null;
let screen = 'login';
let recovering = false;
let busy = false;
let syncTimer;
let inFlight = false;
let generation = 0;
let completing = false;
let authStarting = Boolean(auth);
let slowStartup = false;
let startupError = auth ? '' : 'Account services could not load. Reload PocketPilot online to try again.';
const offered = new Set();

const remote = {
  async pull(id) {
    const { data, error } = await client.from('pocketpilot_ledgers')
      .select('revision,ledger,updated_at').eq('user_id', id).maybeSingle();
    if (error) throw error;
    return data;
  },
  async push(id, state) {
    const { data, error } = await client.rpc(state.data.workspace ? 'pocketpilot_save_workspace' : 'pocketpilot_save_ledger', {
      expected_owner: id, expected_revision: state.revision, operation: state.pending, snapshot: state.data,
    });
    if (error) throw error;
    return data;
  },
};

function show(message) { feedback.textContent = message; }

function showAuthStartup() {
  if (!config) {
    byId('authTitle').textContent = 'Account setup';
    form.hidden = true;
    byId('authTabs').hidden = true;
    byId('retryAuth').hidden = true;
    show(project || key ? 'Check the Supabase setup in the project README.'
      : 'This copy runs in guest mode. To enable account sign-in and sync, connect a Supabase project using the README.');
    return;
  }
  const blocked = authStarting || !auth;
  for (const id of ['authSubmit', 'googleSignIn']) byId(id).disabled = blocked || busy;
  byId('retryAuth').hidden = !slowStartup && !startupError;
  if (startupError) show(startupError);
  else if (slowStartup) show('Sign-in is taking longer than expected. Check your connection or reload to try again. Saved records stay on this device.');
  else if (authStarting) show(authCallback.pending ? 'Completing sign-in…' : 'Checking your saved sign-in session…');
}
function renderProfile() {
  const account = recovering ? null : user;
  const name = profileName(account);
  selectCloudProfile(account?.id ?? null, name);
  const avatar = byId('accountAvatar');
  avatar.textContent = nameInitials(name);
  avatar.hidden = !avatar.textContent;
  byId('accountLabel').textContent = account ? 'Account' : 'Sign in';
}

function offerProfile() {
  if (!user || recovering || profileName(user) || offered.has(user.id)) return;
  const key = profileOfferKey(user.id);
  try {
    if (localStorage.getItem(key)) return;
    localStorage.setItem(key, '1');
  } catch { /* Fall back to the current browser session. */ }
  offered.add(user.id);
  completing = true;
  mode('login');
  if (!dialog.open) dialog.showModal();
  byId('profileDisplayName').focus();
}

function mode(next) {
  screen = next;
  const titles = { login: 'Sign in', signup: 'Create an account', forgot: 'Reset your password', reset: 'Choose a new password' };
  byId('authTitle').textContent = user && !recovering ? (completing ? 'Complete your profile' : 'Your account') : titles[next];
  byId('accountActions').hidden = !user || recovering;
  form.hidden = Boolean(user && !recovering);
  byId('authTabs').hidden = recovering || Boolean(user);
  byId('accountCommands').hidden = completing;
  byId('accountClose').textContent = completing ? 'Not now' : 'Close';
  byId('profileDisplayName').value = profileName(recovering ? null : user);
  byId('authNameField').hidden = next !== 'signup';
  byId('authConfirmField').hidden = next !== 'signup';
  byId('authName').required = next === 'signup';
  byId('authConfirm').required = next === 'signup';
  byId('authName').value = '';
  byId('authConfirm').value = '';
  byId('googleSignIn').hidden = next !== 'login';
  byId('authEmailField').hidden = next === 'reset';
  byId('authPasswordField').hidden = next === 'forgot';
  byId('authEmail').required = next !== 'reset';
  byId('authPassword').required = next !== 'forgot';
  byId('authPassword').value = '';
  byId('authPassword').type = 'password';
  byId('passwordVisibility').textContent = 'Show';
  byId('authPassword').autocomplete = next === 'login' ? 'current-password' : 'new-password';
  byId('authSubmit').textContent = next === 'forgot' ? 'Send recovery email' : next === 'reset' ? 'Save new password' : titles[next];
  byId('accountEmail').textContent = user?.email ?? '';
  show('');
}

function schedule() {
  clearTimeout(syncTimer);
  if (user && !recovering) {
    status.textContent = 'Changes queued. Syncing when online…';
    syncTimer = setTimeout(() => void synchronize(), 350);
  }
}

async function synchronize(replace = false) {
  if (!user || recovering || inFlight) return false;
  if (!navigator.onLine) {
    status.textContent = 'Offline. Saved changes stay on this device.';
    return false;
  }
  const id = user.id;
  const epoch = generation;
  const active = () => user?.id === id && generation === epoch && !recovering;
  const storageKey = accountKey(id);
  const local = {
    read() {
      if (!active()) throw new Error('Account changed');
      return localStorage.getItem(storageKey);
    },
    write(value) {
      if (!active()) throw new Error('Account changed');
      localStorage.setItem(storageKey, JSON.stringify(value));
    },
  };
  inFlight = true;
  status.textContent = 'Synchronizing…';
  try {
    const result = await syncAccount({ id, local, remote, replace });
    if (!active()) return false;
    refreshCloudAccount(id);
    byId('useCloudCopy').hidden = result !== 'conflict';
    if (result === 'conflict') {
      status.textContent = 'Sync conflict. Your local edits are kept. Open Account to review options.';
      return false;
    }
    if (result === 'retry') { schedule(); return false; }
    const saved = readAccount(local.read());
    status.textContent = saved?.syncedAt
      ? `Last synchronized: ${new Date(saved.syncedAt).toLocaleString()}` : 'Connected. Cloud ledger is empty.';
    return true;
  } catch {
    if (active()) {
      status.textContent = 'Sync unavailable. Local records are kept. Retry from Account.';
      try { readAccount(local.read()); }
      catch { byId('useCloudCopy').hidden = false; }
    }
    return false;
  } finally {
    inFlight = false;
    if (!active() && user && !recovering) schedule();
  }
}

function sessionChanged(event, session) {
  const next = session?.user ?? null;
  if (event === 'SIGNED_IN' && next?.id === user?.id && !recovering) return;
  if (event === 'PASSWORD_RECOVERY') recovering = true;
  if (!next) recovering = false;
  if (next?.id !== user?.id || event === 'PASSWORD_RECOVERY') generation++;
  completing = false;
  user = next;
  selectCloudAccount(recovering ? null : user?.id ?? null);
  renderProfile();
  byId('useCloudCopy').hidden = true;
  if (!(event === 'INITIAL_SESSION' && !next && dialog.open)) mode(recovering ? 'reset' : 'login');
  if (recovering && !dialog.open) dialog.showModal();
  if (user && !recovering) { schedule(); offerProfile(); }
  else status.textContent = 'Guest workspace · local only';
}

async function action(run) {
  if (busy || authStarting || !auth) return;
  startupError = '';
  busy = true;
  byId('authSubmit').disabled = true;
  byId('googleSignIn').disabled = true;
  byId('saveDisplayName').disabled = true;
  dialog.setAttribute('aria-busy', 'true');
  show('Working…');
  try { await run(); } catch (error) { show(error.message || 'The request failed. Try again.'); }
  finally {
    busy = false;
    byId('saveDisplayName').disabled = false;
    dialog.removeAttribute('aria-busy');
    showAuthStartup();
  }
}
function check(result) { if (result.error) throw result.error; return result.data; }

byId('accountOpen').addEventListener('click', () => {
  completing = false;
  mode(recovering ? 'reset' : 'login');
  showAuthStartup();
  dialog.showModal();
});
byId('accountClose').addEventListener('click', () => dialog.close());
byId('retryAuth').addEventListener('click', () => location.reload());
dialog.addEventListener('close', () => { completing = false; });
byId('profileForm').addEventListener('submit', (event) => {
  event.preventDefault();
  void action(async () => {
    if (!user || recovering) return;
    const id = user.id;
    const epoch = generation;
    const name = cleanName(byId('profileDisplayName').value);
    if (!name) throw new Error('Enter a display name using 80 characters or fewer.');
    const result = check(await auth.updateUser({ data: { full_name: name } }));
    if (generation !== epoch || user?.id !== id || result.user?.id !== id) return;
    user = result.user;
    renderProfile();
    completing = false;
    mode('login');
    show('Display name saved.');
  });
});
byId('authTabs').addEventListener('click', (event) => {
  if (!busy && event.target.dataset.screen) {
    mode(event.target.dataset.screen);
    showAuthStartup();
  }
});
byId('passwordVisibility').addEventListener('click', () => {
  const field = byId('authPassword');
  field.type = field.type === 'password' ? 'text' : 'password';
  byId('passwordVisibility').textContent = field.type === 'password' ? 'Show' : 'Hide';
});
form.addEventListener('submit', (event) => {
  event.preventDefault();
  void action(async () => {
    const email = byId('authEmail').value.trim();
    const password = byId('authPassword').value;
    if (screen === 'signup') {
      const data = signupProfile(byId('authName').value, password, byId('authConfirm').value);
      const result = check(await auth.signUp({ email, password, options: { emailRedirectTo: callback, data } }));
      if (result.session) dialog.close();
      else show('Check your email for the verification link before signing in.');
    } else if (screen === 'forgot') {
      check(await auth.resetPasswordForEmail(email, { redirectTo: callback }));
      show('If an account matches this address, check your email for a recovery link.');
    } else if (screen === 'reset' && recovering) {
      if (password.length < 8) throw new Error('Use at least eight password characters.');
      check(await auth.updateUser({ password }));
      recovering = false;
      sessionChanged('RECOVERY_COMPLETE', { user });
      show('Password updated.');
    } else if (screen === 'login') {
      check(await auth.signInWithPassword({ email, password }));
      dialog.close();
    }
  });
});
byId('googleSignIn').addEventListener('click', () => void action(async () => {
  check(await auth.signInWithOAuth({ provider: 'google', options: { redirectTo: callback } }));
}));
byId('logout').addEventListener('click', () => void action(async () => {
  check(await auth.signOut({ scope: 'local' }));
  sessionChanged('SIGNED_OUT', null);
  dialog.close();
}));
byId('retrySync').addEventListener('click', () => void synchronize());
byId('useCloudCopy').addEventListener('click', () => {
  if (confirm('Use the cloud copy for other changes? Pending permanent book clears will still be synchronized. Export a JSON backup first to retain other edits.')) void synchronize(true);
});
byId('importGuest').addEventListener('click', async () => {
  const id = user?.id;
  if (!id || !confirm('Copy guest Real Mode records to this cloud account? The original guest records stay on this device.')) return;
  if (!(await synchronize()) || user?.id !== id) { show('Connect and synchronize before importing guest data.'); return; }
  try {
    if (importGuestLedger(id)) show('Guest records copied. Check the sync status.');
  } catch (error) { show(error.message); }
});

attachCloud(schedule);
if (auth) {
  auth.onAuthStateChange((event, session) => {
    // Startup owns the initial result, including SIGNED_IN emitted during code exchange.
    if (authStarting || event === 'INITIAL_SESSION') return;
    if (event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED') {
      if (session?.user?.id === user?.id && user && !recovering) {
        user = session.user;
        renderProfile();
      } else if (event === 'TOKEN_REFRESHED' && session?.user && !user && startupError && !authCallback.pending) {
        // A background refresh can recover a session after startup failed offline.
        setTimeout(() => {
          if (user || recovering || !startupError) return;
          startupError = '';
          sessionChanged('SIGNED_IN', session);
          showAuthStartup();
        }, 0);
      }
      return;
    }
    setTimeout(() => sessionChanged(event, session), 0);
  });
  showAuthStartup();
  if (authCallback.pending) {
    mode('login');
    dialog.showModal();
    dialog.setAttribute('aria-busy', 'true');
    show('Completing sign-in…');
  }
  const startupTimer = setTimeout(() => {
    slowStartup = true;
    if (dialog.open) showAuthStartup();
  }, 10000);
  void (async () => {
    try {
      const { event, session } = await initializeAuth(auth, authCallback);
      if (authCallback.pending && event !== 'PASSWORD_RECOVERY' && dialog.open) dialog.close();
      sessionChanged(event, session);
    } catch (error) {
      if (!dialog.open) dialog.showModal();
      startupError = error.message || 'Sign-in could not be completed. Try again.';
    } finally {
      clearTimeout(startupTimer);
      authStarting = false;
      slowStartup = false;
      dialog.removeAttribute('aria-busy');
      if (!startupError) show('');
      showAuthStartup();
      if (authCallback.pending) history.replaceState(history.state, '', authCallback.cleanURL);
    }
  })();
} else if (authCallback.pending) {
  dialog.showModal();
  showAuthStartup();
}
window.addEventListener('online', () => void synchronize());
window.addEventListener('offline', () => { if (user) status.textContent = 'Offline. Saved changes stay on this device.'; });
window.addEventListener('focus', () => { renderProfile(); void synchronize(); });
window.addEventListener('storage', (event) => {
  if (user && event.key === accountKey(user.id)) {
    refreshCloudAccount(user.id);
    schedule();
  }
});
setInterval(() => { if (document.visibilityState === 'visible') void synchronize(); }, 30000);
