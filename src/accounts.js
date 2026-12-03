// Account list for the account switcher (discussion #135).
//
// The top-level sessionKey / sessionKey_encrypted / organizationId entries stay
// the live credentials of the ACTIVE account, so existing code keeps reading
// them and an older build still works after a rollback. Each account in
// `accounts` keeps its own copy, written back by syncFromStore().
//
// The first account uses Electron's default session (partition null), so an
// existing login is left where it is. Every further account gets its own
// persistent partition, i.e. its own cookie jar.
const { randomUUID } = require('crypto');

// Deliberately avoids the session purple and weekly blue.
const COLORS = ['#1d9e75', '#d85a30', '#d4537e', '#ba7517', '#639922', '#888780'];

function copyKey(from, account) {
  if (from.sessionKey_encrypted) {
    account.sessionKey_encrypted = from.sessionKey_encrypted;
    delete account.sessionKey;
  } else if (from.sessionKey) {
    account.sessionKey = from.sessionKey;
    delete account.sessionKey_encrypted;
  }
}

function createAccounts({ store, makeId = randomUUID }) {
  const list = () => store.get('accounts', []);

  function getActive() {
    const all = list();
    return all.find(a => a.id === store.get('activeAccountId')) || all[0] || null;
  }

  const activePartition = () => getActive()?.partition || null;

  function nextColor(all) {
    return COLORS.find(c => !all.some(a => a.color === c)) || COLORS[all.length % COLORS.length];
  }

  const liveCredentials = () => ({
    organizationId: store.get('organizationId'),
    sessionKey: store.get('sessionKey'),
    sessionKey_encrypted: store.get('sessionKey_encrypted')
  });

  // Make `account` the live credentials.
  function apply(account) {
    for (const key of ['organizationId', 'sessionKey', 'sessionKey_encrypted']) {
      if (account[key]) store.set(key, account[key]);
      else store.delete(key);
    }
    store.set('activeAccountId', account.id);
  }

  // Copy the live credentials into the active account, creating the first
  // account from an existing login. Missing live values never erase stored ones.
  function syncFromStore() {
    const live = liveCredentials();
    const all = list();
    const active = getActive();
    if (!active) {
      if (!live.organizationId || !(live.sessionKey || live.sessionKey_encrypted)) return null;
      const first = { id: makeId(), name: '', color: nextColor(all), partition: null,
        organizationId: live.organizationId };
      copyKey(live, first);
      store.set('accounts', [first]);
      store.set('activeAccountId', first.id);
      return first;
    }
    const updated = { ...active };
    if (live.organizationId) updated.organizationId = live.organizationId;
    copyKey(live, updated);
    store.set('accounts', all.map(a => (a.id === updated.id ? updated : a)));
    store.set('activeAccountId', updated.id);
    return updated;
  }

  // Reserve an id and cookie jar for a login that has not completed yet.
  function createDraft() {
    const id = makeId();
    return { id, partition: list().length ? `persist:account-${id}` : null };
  }

  function add(draft, { name = '', organizationId, sessionKey, sessionKey_encrypted }) {
    syncFromStore();
    const all = list();
    const account = { id: draft.id, name, color: nextColor(all), partition: draft.partition,
      organizationId };
    copyKey({ sessionKey, sessionKey_encrypted }, account);
    store.set('accounts', [...all, account]);
    apply(account);
    store.delete('latestUsageData');
    return account;
  }

  function activate(id) {
    syncFromStore();
    const target = list().find(a => a.id === id);
    if (!target) throw new Error('Unknown account.');
    apply(target);
    store.delete('latestUsageData');
    return target;
  }

  // Log out of the active account. Returns the account that took over, or null.
  function removeActive() {
    const active = getActive();
    const remaining = list().filter(a => a.id !== active?.id);
    store.set('accounts', remaining);
    if (remaining.length) {
      apply(remaining[0]);
      store.delete('latestUsageData');
      return remaining[0];
    }
    store.delete('activeAccountId');
    store.delete('sessionKey');
    store.delete('sessionKey_encrypted');
    store.delete('organizationId');
    return null;
  }

  return { list, getActive, activePartition, syncFromStore, createDraft, add, activate, removeActive };
}

module.exports = { createAccounts, COLORS };
