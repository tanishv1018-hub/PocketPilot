import { readAuthCallback } from './auth-bootstrap.js';

export const tutorialKey = 'pocketpilot_tutorial_v1';
const upgradePath = '.pocketpilot-returning';
const firstTutorialShell = 21;

const steps = [
  {
    title: 'Welcome to PocketPilot',
    description: 'Follow your allowance from one receipt to the next. This walkthrough shows you where to find the controls without changing your records.',
    target: '#dashboardHome .brand-lockup, #dashboardGreeting',
  },
  {
    title: 'Start with your allowance',
    description: 'Enter the amount and date you received it. Your available balance starts with the spendable allowance and any carryover, then changes as you record spending or extra money.',
    route: 'Start your first cycle, or choose Start new cycle when your next allowance arrives.',
    target: '#allowanceInput, #rolloverOpen',
  },
  {
    title: 'Log spending and Extra Funds',
    description: 'After starting a cycle, log expenses with a category to track where your money goes. Use Extra Funds for money received outside your allowance. It adds to your balance in full.',
    route: 'Dashboard → Log expense or Add funds',
    target: '.quick-primary',
  },
  {
    title: 'Choose how you save',
    description: 'Automatic Savings can reserve a percentage of future allowances. A cycle savings goal is a target. Both are bookkeeping tools, and your money stays where it is.',
    route: 'Tools → Automatic Savings, or the Cycle savings goal card',
    target: '#goalInput, #workspaceTools summary',
  },
  {
    title: 'Add people and payment labels',
    description: 'Use Individual Mode for a personal view or Family Mode to add member labels. Member selection is optional. Payment method labels, such as Cash or UPI, are optional in either mode.',
    route: 'Tools → Individual / Family Mode & payment methods',
    target: '#workspaceTools summary',
  },
  {
    title: 'Review reports and manage books',
    description: 'Review weekly and category spending in Analytics or filter by member or payment in Tools. Start a fresh book to archive your current one. Export a JSON backup before permanently clearing a book.',
    route: 'Analytics, or Tools → Filter by member or payment / Manage books',
    target: '#workspaceTools summary',
  },
];

export async function shouldShowTutorial({ storage, cacheStorage, scope, authPending = false }) {
  if (!storage || authPending) return false;
  try {
    if (storage.getItem(tutorialKey)) return false;

    const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index) ?? '');
    const hasLocalWorkspace = keys.some((key) =>
      key.startsWith('pocketpilot_') || /^sb-[\w-]+-auth-token$/.test(key));
    const shellPrefix = `pocketpilot-shell:${encodeURIComponent(scope)}:`;
    const isReturning = hasLocalWorkspace || (cacheStorage && (
      await cacheStorage.match(new URL(upgradePath, scope).href) ||
      (await cacheStorage.keys()).some((key) => {
        const version = Number(key.slice(shellPrefix.length));
        return key.startsWith(shellPrefix) && Number.isInteger(version) && version > 0 && version < firstTutorialShell;
      })
    ));
    if (isReturning) {
      storage.setItem(tutorialKey, 'returning');
      return false;
    }
    return true;
  } catch {
    // Honor manual replay when this browser cannot persist or read the onboarding preference.
    return false;
  }
}

export function installHelpUI({ document, window, storage, cacheStorage, scope, authPending }) {
  const byId = (id) => document.getElementById(id);
  const tools = byId('workspaceTools');
  const tutorial = byId('tutorialDialog');
  const guide = byId('guideDialog');
  const heading = byId('tutorialTitle');
  const back = byId('tutorialBack');
  const next = byId('tutorialNext');
  let step = 0;
  let highlighted;
  let throughTools = false;
  let opened = false;
  let originalScroll;

  function renderStep() {
    const item = steps[step];
    heading.textContent = item.title;
    byId('tutorialDescription').textContent = item.description;
    byId('tutorialRoute').textContent = item.route ?? '';
    byId('tutorialRoute').hidden = !item.route;
    byId('tutorialStep').textContent = `Step ${step + 1} of ${steps.length}`;
    const progress = byId('tutorialProgress');
    progress.max = steps.length;
    progress.value = step + 1;
    back.disabled = step === 0;
    next.textContent = step === steps.length - 1 ? 'Get Started' : 'Next';
    highlighted?.classList.remove('tutorial-highlight');
    highlighted = document.querySelector(item.target);
    if (highlighted?.getClientRects().length) {
      highlighted.classList.add('tutorial-highlight');
      highlighted.scrollIntoView({ block: 'start', inline: 'nearest', behavior: 'instant' });
    }
    tutorial.scrollTop = 0;
    heading.focus({ preventScroll: true });
  }

  function openTutorial(manual = false) {
    if (!manual) {
      try {
        if (storage.getItem(tutorialKey)) return;
        storage.setItem(tutorialKey, 'offered');
      } catch { return; }
    }
    opened = true;
    throughTools = manual;
    originalScroll = window.scrollY;
    if (manual) tools.open = false;
    step = 0;
    tutorial.showModal();
    renderStep();
  }

  function dismissTutorial(preference) {
    try {
      if (storage && storage.getItem(tutorialKey) !== 'completed') storage.setItem(tutorialKey, preference);
    } catch { /* Dismissal still works for this visit. */ }
    tutorial.close();
  }

  back.addEventListener('click', () => {
    if (step > 0) {
      step--;
      renderStep();
    }
  });
  next.addEventListener('click', () => {
    if (step === steps.length - 1) dismissTutorial('completed');
    else {
      step++;
      renderStep();
    }
  });
  byId('tutorialSkip').addEventListener('click', () => dismissTutorial('skipped'));
  tutorial.addEventListener('cancel', (event) => {
    event.preventDefault();
    dismissTutorial('skipped');
  });
  tutorial.addEventListener('close', () => {
    highlighted?.classList.remove('tutorial-highlight');
    highlighted = null;
    window.scrollTo({ top: originalScroll, behavior: 'instant' });
    const focus = throughTools ? tools.querySelector('summary') : byId('appContent');
    focus?.focus({ preventScroll: true });
  });
  byId('tutorialReplay').addEventListener('click', () => openTutorial(true));

  byId('guideOpen').addEventListener('click', () => {
    tools.open = false;
    guide.showModal();
    guide.scrollTop = 0;
    byId('guideTitle').focus({ preventScroll: true });
  });
  byId('guideClose').addEventListener('click', () => guide.close());
  guide.addEventListener('close', () => tools.querySelector('summary').focus({ preventScroll: true }));

  return shouldShowTutorial({ storage, cacheStorage, scope, authPending }).then((show) => {
    if (show && !opened && !document.querySelector('dialog[open]')) openTutorial();
  });
}

if (typeof document !== 'undefined') {
  let storage;
  let cacheStorage;
  try { storage = window.localStorage; } catch { /* Manual help works without storage. */ }
  try { cacheStorage = window.caches; } catch { /* Storage permissions can vary by browser. */ }
  void installHelpUI({
    document, window, storage, cacheStorage,
    scope: new URL('./', document.baseURI).href,
    authPending: readAuthCallback(location.href).pending,
  });
}
