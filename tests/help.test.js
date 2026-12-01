import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { installHelpUI, shouldShowTutorial, tutorialKey } from '../help-ui.js';

const scope = 'https://example.test/PocketPilot/';
const prefix = `pocketpilot-shell:${encodeURIComponent(scope)}:`;
const cache = (keys = [], marker = false) => ({
  keys: async () => keys,
  match: async (url) => marker && url === scope + '.pocketpilot-returning',
});
function storage(initial = []) {
  const contents = new Map(initial);
  return {
    get length() { return contents.size; },
    key: (index) => [...contents.keys()][index],
    getItem: (key) => contents.get(key) ?? null,
    setItem: (key, value) => contents.set(key, value),
    contents,
  };
}

test('only a fresh visitor is offered onboarding', async () => {
  assert.equal(await shouldShowTutorial({ storage: storage(), cacheStorage: cache([prefix + '21']), scope }), true);
  assert.equal(await shouldShowTutorial({ storage: storage(), cacheStorage: cache(['unrelated-shell:20']), scope }), true);
  for (const key of ['pocketpilot_irregular_cycles_v1', 'pocketpilot_test_cycles_v1',
    'pocketpilot_account_v1:person', 'sb-example-auth-token']) {
    const prior = storage([[key, '{"saved":true}']]);
    assert.equal(await shouldShowTutorial({ storage: prior, cacheStorage: cache(), scope }), false);
    assert.equal(prior.getItem(tutorialKey), 'returning');
    assert.equal(prior.getItem(key), '{"saved":true}');
  }
  assert.equal(await shouldShowTutorial({ storage: storage(), cacheStorage: cache(), scope, authPending: true }), false);
  assert.equal(await shouldShowTutorial({ storage: null, cacheStorage: cache(), scope }), false);
});

test('an existing visitor with no ledger is not interrupted by the service worker upgrade', async () => {
  for (const cacheStorage of [cache([prefix + '20']), cache([prefix + '21'], true)]) {
    const prior = storage();
    assert.equal(await shouldShowTutorial({ storage: prior, cacheStorage, scope }), false);
    assert.equal(prior.getItem(tutorialKey), 'returning');
    assert.equal(await shouldShowTutorial({ storage: prior, cacheStorage: cache(), scope }), false);
  }
});

async function fixture(preferences = storage()) {
  const nodes = new Map();
  let focused;
  function element(id) {
    if (!nodes.has(id)) {
      const listeners = {};
      const classes = new Set();
      nodes.set(id, {
        listeners, classes, open: false,
        addEventListener: (name, callback) => { listeners[name] = callback; },
        showModal() { this.open = true; },
        close() { this.open = false; listeners.close?.(); },
        querySelector: () => element('summary'),
        getClientRects: () => [true],
        scrollIntoView() {},
        focus: () => { focused = id; },
        classList: { add: (name) => classes.add(name), remove: (name) => classes.delete(name) },
      });
    }
    return nodes.get(id);
  }
  const document = {
    getElementById: element,
    querySelector: (selector) => selector === 'dialog[open]' ?
      [...nodes.entries()].find(([id, node]) => id.endsWith('Dialog') && node.open)?.[1] : element(selector),
  };
  await installHelpUI({ document, window: { scrollY: 0, scrollTo() {} },
    storage: preferences, cacheStorage: cache(), scope });
  return { element, preferences, click: (id) => element(id).listeners.click(), focused: () => focused };
}

test('complete, Back, and replay update progress without mutating workspace data', async () => {
  const ui = await fixture();
  assert.equal(ui.element('tutorialDialog').open, true);
  assert.equal(ui.element('tutorialProgress').value, 1);
  assert.equal(ui.element('tutorialBack').disabled, true);
  ui.click('tutorialNext');
  assert.equal(ui.element('tutorialProgress').value, 2);
  assert.equal(ui.focused(), 'tutorialTitle');
  ui.click('tutorialBack');
  assert.equal(ui.element('tutorialProgress').value, 1);
  for (let step = 1; step < ui.element('tutorialProgress').max; step++) ui.click('tutorialNext');
  assert.equal(ui.element('tutorialNext').textContent, 'Get Started');
  ui.click('tutorialNext');
  assert.equal(ui.element('tutorialDialog').open, false);
  assert.deepEqual([...ui.preferences.contents], [[tutorialKey, 'completed']]);
  assert.equal(ui.focused(), 'appContent');

  const nextVisit = await fixture(ui.preferences);
  assert.equal(nextVisit.element('tutorialDialog').open, false);
  nextVisit.click('tutorialReplay');
  assert.equal(nextVisit.element('tutorialProgress').value, 1);
  nextVisit.click('tutorialSkip');
  assert.equal(nextVisit.preferences.getItem(tutorialKey), 'completed');
  assert.equal(nextVisit.focused(), 'summary');
});

test('Skip Tutorial and Escape stop automatic onboarding but permit manual replay', async () => {
  for (const close of ['skip', 'escape']) {
    const ui = await fixture();
    if (close === 'skip') ui.click('tutorialSkip');
    else ui.element('tutorialDialog').listeners.cancel({ preventDefault() {} });
    assert.equal(ui.element('tutorialDialog').open, false);
    assert.deepEqual([...ui.preferences.contents], [[tutorialKey, 'skipped']]);
    const next = await fixture(ui.preferences);
    assert.equal(next.element('tutorialDialog').open, false);
    next.click('tutorialReplay');
    assert.equal(next.element('tutorialDialog').open, true);
  }
});

test('the guide has named native controls and is available to existing users', async () => {
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /<button[^>]+id="guideOpen"[^>]+aria-haspopup="dialog">How to Use PocketPilot<\/button>/);
  assert.match(html, /<dialog[^>]+id="guideDialog"[^>]+aria-labelledby="guideTitle"/);
  const content = html.match(/<dialog id="guideDialog"[\s\S]+?<\/dialog>/)[0];
  assert.equal([...content.matchAll(/<details[^>]*>\s*<summary>/g)].length, 11);
  const ui = await fixture(storage([['pocketpilot_irregular_cycles_v1', '{}']]));
  ui.click('guideOpen');
  assert.equal(ui.element('guideDialog').open, true);
  assert.equal(ui.focused(), 'guideTitle');
  ui.click('guideClose');
  assert.equal(ui.element('guideDialog').open, false);
  assert.equal(ui.focused(), 'summary');
});
