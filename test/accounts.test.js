const test = require('node:test');
const assert = require('node:assert/strict');
const { createAccounts, initials, defaultName } = require('../src/accounts');

test('badge initials follow the word count', () => {
  assert.equal(initials('work'), 'W');
  assert.equal(initials('Side Project'), 'SP');
  assert.equal(initials('john.q.smith'), 'JQ');
  assert.equal(initials(''), '?');
});

test('suggested names drop email domains and organization suffixes', () => {
  assert.equal(defaultName([{ name: "me@example.com's Organization" }], 'x'), 'me');
  assert.equal(defaultName([{ name: 'Personal' }, { name: 'Acme', isTeam: true }], 'x'), 'Acme');
  assert.equal(defaultName([], 'Account 2'), 'Account 2');
  assert.equal(defaultName([{ name: 'A very long organization name indeed' }], 'x').length <= 20, true);
});

test('a sign-in flag stays on one account, and re-login ignores that account when checking duplicates', () => {
  const { accounts } = setup({ organizationId: 'org1', sessionKey: 'k1' });
  const first = accounts.syncFromStore();
  const second = accounts.add(accounts.createDraft(), { name: 'two', organizationId: 'org2', sessionKey: 'k2' });
  accounts.updateActive({ needsLogin: true });
  accounts.updateActive({ name: 'renamed' });
  assert.equal(accounts.getActive().needsLogin, true);
  assert.equal(accounts.list()[0].needsLogin, undefined);
  assert.equal(accounts.isDuplicate(['org2'], second.id), false);
  assert.equal(accounts.isDuplicate(['org1'], second.id), true);
  assert.notEqual(first.id, second.id);
  accounts.updateActive({ needsLogin: false });
  assert.equal('needsLogin' in accounts.getActive(), false);
});

test('names are trimmed and a repeated login is detected', () => {
  const { accounts } = setup({ organizationId: 'org1', sessionKey: 'k1' });
  accounts.syncFromStore();
  assert.equal(accounts.isDuplicate(['org1']), true);
  assert.equal(accounts.isDuplicate(['org1', 'team']), false);
  const added = accounts.add(accounts.createDraft(), { name: '  ', organizationId: 'org2',
    organizations: [{ id: 'org2' }, { id: 'team' }], sessionKey: 'k2' });
  assert.equal(added.name, 'Account 2');
  assert.equal(accounts.isDuplicate(['team', 'org2']), true);
  assert.equal(accounts.updateActive({ name: '  Work  ' }).name, 'Work');
});

function fakeStore(initial = {}) {
  const data = { ...initial };
  return {
    data,
    get: (k, d) => (k in data ? structuredClone(data[k]) : d),
    set: (k, v) => { data[k] = structuredClone(v); },
    delete: (k) => { delete data[k]; }
  };
}

function setup(initial) {
  let n = 0;
  const store = fakeStore(initial);
  return { store, accounts: createAccounts({ store, makeId: () => `id${++n}` }) };
}

test('an existing login becomes the first account on the default jar', () => {
  const { store, accounts } = setup({ organizationId: 'org1', sessionKey_encrypted: 'enc1' });
  const first = accounts.syncFromStore();
  assert.equal(first.partition, null);
  assert.equal(first.organizationId, 'org1');
  assert.equal(first.sessionKey_encrypted, 'enc1');
  assert.equal(store.data.organizationId, 'org1');
  accounts.syncFromStore();
  assert.equal(accounts.list().length, 1);
});

test('no account is created while logged out', () => {
  const { accounts } = setup({});
  assert.equal(accounts.syncFromStore(), null);
  assert.deepEqual(accounts.list(), []);
  assert.equal(accounts.createDraft().partition, null);
});

test('missing live credentials do not erase the stored account', () => {
  const { store, accounts } = setup({ organizationId: 'org1', sessionKey: 'k1' });
  accounts.syncFromStore();
  store.delete('sessionKey');
  store.delete('organizationId');
  const active = accounts.syncFromStore();
  assert.equal(active.sessionKey, 'k1');
  assert.equal(active.organizationId, 'org1');
});

test('adding and switching swaps the live credentials and cookie jar', () => {
  const { store, accounts } = setup({ organizationId: 'org1', sessionKey_encrypted: 'enc1' });
  const first = accounts.syncFromStore();
  const draft = accounts.createDraft();
  assert.equal(draft.partition, `persist:account-${draft.id}`);
  store.set('latestUsageData', { old: true });
  const second = accounts.add(draft, { name: 'Work', organizationId: 'org2', sessionKey: 'k2' });
  assert.notEqual(second.color, first.color);
  assert.equal(store.data.sessionKey, 'k2');
  assert.equal(store.data.sessionKey_encrypted, undefined);
  assert.equal(store.data.latestUsageData, undefined);
  accounts.activate(first.id);
  assert.equal(store.data.organizationId, 'org1');
  assert.equal(store.data.sessionKey_encrypted, 'enc1');
  assert.equal(store.data.sessionKey, undefined);
  assert.equal(accounts.activePartition(), null);
});

test('an organization change is saved to the active account only', () => {
  const { store, accounts } = setup({ organizationId: 'org1', sessionKey: 'k1' });
  accounts.syncFromStore();
  accounts.add(accounts.createDraft(), { organizationId: 'org2', sessionKey: 'k2' });
  store.set('organizationId', 'org2b');
  accounts.syncFromStore();
  assert.deepEqual(accounts.list().map(a => a.organizationId), ['org1', 'org2b']);
});

test('logout removes the active account and falls back to another', () => {
  const { store, accounts } = setup({ organizationId: 'org1', sessionKey: 'k1' });
  accounts.syncFromStore();
  accounts.add(accounts.createDraft(), { organizationId: 'org2', sessionKey: 'k2' });
  assert.equal(accounts.removeActive().organizationId, 'org1');
  assert.equal(store.data.sessionKey, 'k1');
  assert.equal(accounts.removeActive(), null);
  assert.equal(store.data.sessionKey, undefined);
  assert.equal(store.data.organizationId, undefined);
  assert.deepEqual(accounts.list(), []);
});

test('switching to an unknown account is rejected', () => {
  const { accounts } = setup({});
  assert.throws(() => accounts.activate('nope'), /Unknown account/);
});
