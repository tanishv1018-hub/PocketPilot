const installButton = document.getElementById('installButton');
const updateButton = document.getElementById('updateButton');
const status = document.getElementById('pwaStatus');
let installPrompt;

window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  installPrompt = event;
  installButton.hidden = false;
});

window.addEventListener('appinstalled', () => {
  installPrompt = undefined;
  installButton.hidden = true;
});

installButton.addEventListener('click', async () => {
  const prompt = installPrompt;
  if (!prompt) return;
  installPrompt = undefined;
  installButton.hidden = true;
  try {
    await prompt.prompt();
  } catch {
    status.textContent = 'Use your browser’s menu to look for an installation option.';
  }
});

if (window.isSecureContext && 'serviceWorker' in navigator) {
  let applyingUpdate = false;
  let registration;
  let lastUpdateCheck = 0;
  const workerURL = new URL('sw.js', document.baseURI).href;
  const isControlled = () => navigator.serviceWorker.controller?.scriptURL === workerURL;
  const showUpdateStatus = () => {
    updateButton.hidden = !registration?.waiting || !isControlled();
    if (!updateButton.hidden) status.textContent = 'A PocketPilot update is ready.';
    else if (isControlled()) status.textContent = 'Available offline on this device.';
  };
  const checkForUpdate = () => {
    if (!registration || !navigator.onLine || registration.installing || registration.waiting ||
        Date.now() - lastUpdateCheck < 60000) return;
    lastUpdateCheck = Date.now();
    void registration.update().catch(() => { /* Keep the current working shell. */ });
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') checkForUpdate();
  });
  window.addEventListener('online', checkForUpdate);
  window.addEventListener('pageshow', (event) => { if (event.persisted) checkForUpdate(); });

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (applyingUpdate && isControlled()) window.location.reload();
    else showUpdateStatus();
  });

  updateButton.addEventListener('click', () => {
    const worker = registration?.waiting;
    if (!worker) {
      showUpdateStatus();
      return;
    }
    if (!window.confirm('Update PocketPilot and reload this tab? Save any unfinished entries first. Saved records will be kept.')) return;
    applyingUpdate = true;
    updateButton.hidden = true;
    status.textContent = 'Applying update…';
    try {
      worker.postMessage({ type: 'APPLY_UPDATE' });
    } catch {
      applyingUpdate = false;
      showUpdateStatus();
      status.textContent = 'The update could not start. Reload while online and try again.';
    }
  });

  const watchWorker = (worker) => {
    worker?.addEventListener('statechange', () => {
      showUpdateStatus();
      if (worker.state === 'redundant' && !isControlled()) {
        status.textContent = 'Offline setup could not finish. Reload while online to retry.';
      }
    });
  };

  showUpdateStatus();
  navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' })
    .then((registered) => {
      registration = registered;
      lastUpdateCheck = Date.now();
      showUpdateStatus();
      watchWorker(registration.installing);
      registration.addEventListener('updatefound', () => watchWorker(registration.installing));
    })
    .catch(() => {
      if (!isControlled()) status.textContent = 'Offline setup is unavailable in this browser session.';
    });
}
