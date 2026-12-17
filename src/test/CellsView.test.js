'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const script = fs.readFileSync(path.join(__dirname, '..', 'www', 'js', 'cells.js'), 'utf8');
const element = () => ({ children: [], textContent: '', className: '', events: {},
  addEventListener(name, listener) { this.events[name] = listener; },
  classList: { hidden: true, add() { this.hidden = true; },
    remove() { this.hidden = false; } },
  replaceChildren(...items) { this.children = [...items]; },
  append(...items) { this.children.push(...items); } });

test('Cell deletion needs one confirmation and shows queueing without pretending completion', async () => {
  let confirmed = false, calls = 0, changed = 0, poll;
  const actionStatus = element(), node = element(), list = element();
  node.querySelector = selector => selector === '#cells-action-status' ? actionStatus : null;
  const context = { window: { confirm: () => confirmed }, document: { createElement: element } };
  vm.runInNewContext(script, context);
  context.window.awgCells({ api: { removeCell: async () => { calls++; return { queued: true }; } },
    node, list, summary: element(), translate: key => key, onClientsChanged: async () => { changed++; },
    createPoller: options => { poll = options; return { start() {}, stop() {} }; } });
  const cell = { id: 'a'.repeat(32), status: 'consumed', phase: 'closed', affectedClients: 2 };
  poll.onData({ state: 'ready', cells: [cell] });
  const button = list.children[0].children.at(-1);
  await button.events.click(); assert.equal(calls, 0);
  confirmed = true; await button.events.click();
  assert.equal(calls, 1); assert.equal(changed, 1);
  assert.equal(actionStatus.textContent, 'cellsRemoveQueued'); assert.equal(button.disabled, true);
  poll.onData({ state: 'ready', cells: [{ ...cell, maintenance: { action: 'remove', completed: false } }] });
  assert.equal(list.children[0].children.at(-2).disabled, true);
  assert.equal(list.children[0].children.at(-1).textContent, 'cellsRevoke');
});

test('Cell view hides missing data and never turns stale data into a false zero', () => {
  const context = { window: {}, document: { createElement: () => element() } };
  vm.runInNewContext(script, context);
  const node = element(), summary = element(), list = element();
  let pollerOptions;
  let started = 0, stopped = 0;
  const view = context.window.awgCells({ api: { cellsInfo() {} }, node, summary, list,
    translate: (key, values) => `${key}:${values?.count ?? ''}`,
    createPoller: options => { pollerOptions = options;
      return { start: () => { started++; }, stop: () => { stopped++; } }; } });
  view.start();
  assert.equal(started, 1);
  pollerOptions.onData({ state: 'ready', cells: [{ id: 'a'.repeat(32),
    status: 'consumed', phase: 'closed', settings: {
      desiredRevision: 2, confirmedRevision: 1 } }] });
  assert.equal(node.classList.hidden, false);
  assert.equal(summary.textContent, 'cellsCount:1');
  assert.equal(list.children[0].children[0].textContent, '#aaaaaaaa');
  pollerOptions.onData({ state: 'stale', cells: [] });
  assert.equal(summary.textContent, 'cellsStale:');
  assert.equal(list.children.length, 0);
  pollerOptions.onData({ state: 'unavailable', cells: [] });
  assert.equal(node.classList.hidden, true);
  view.stop();
  assert.equal(stopped, 1);
});

test('Cell invitation is shown only on request and cleared when dialog closes', async () => {
  const handlers = {};
  const button = { disabled: false, addEventListener: (event, handler) => { handlers[event] = handler; } };
  const status = element();
  const code = { value: '', focus() {} };
  const dialog = { open: false, addEventListener: (event, handler) => { dialog[event] = handler; },
    showModal() { this.open = true; }, close() { this.open = false; this['close'](); } };
  const node = { ...element(), querySelector: selector => ({ '#issue-cell': button,
    '#cells-action-status': status })[selector] };
  const context = { window: {}, document: { createElement: () => element(),
    querySelector: selector => ({ '#cell-invitation-dialog': dialog,
      '#cell-invitation-code': code })[selector] } };
  vm.runInNewContext(script, context);
  const view = context.window.awgCells({ api: { cellsInfo() {},
    issueCellInvitation: async () => ({ code: 'x'.repeat(40) }) }, node, summary: element(), list: element(),
  translate: key => key, createPoller: () => ({ start() {}, stop() {} }) });
  await handlers.click();
  assert.equal(dialog.open, true, status.textContent);
  assert.equal(code.value, 'x'.repeat(40));
  assert.equal(button.disabled, false);
  dialog.close();
  assert.equal(code.value, '');
  view.stop();
});

test('technical control status is explicit and stale observations never appear connected', () => {
  const context = { window: {}, document: { createElement: () => element() } };
  vm.runInNewContext(script, context);
  const list = element(); let poll;
  context.window.awgCells({ api: {}, node: element(), summary: element(), list,
    translate: key => key, createPoller: options => { poll = options; return { start() {}, stop() {} }; } });
  const sample = receivedAt => ({ state: 'ready', cells: [{ id: 'a'.repeat(32),
    status: 'consumed', phase: 'closed', control: { path: 'technical', receivedAt } }] });
  poll.onData(sample(Date.now()));
  assert.equal(list.children[0].children[2].children[0].textContent, 'cellsControlTechnical');
  assert.equal(list.children[0].children[2].children[1].textContent, 'cellsControlHint');
  poll.onData(sample(Date.now() - 120001));
  assert.equal(list.children[0].children[2].children[0].textContent, 'cellsControlUnknown');
});

test('current list separates history, removal receipts and unused invitations even on a delayed poll', async () => {
  const node = element(), list = element(), summary = element(), action = element(), calls = [];
  node.querySelector = selector => selector === '#cells-action-status' ? action : null;
  let poll, confirmed = false;
  const context = { window: { confirm: () => confirmed }, document: { createElement: element } };
  vm.runInNewContext(script, context);
  context.window.awgCells({ api: { cancelCellInvitation: async id => calls.push(id) },
    node, list, summary, translate: (key, values) => key + (values?.count ?? ''),
    createPoller: options => { poll = options; return { start() {}, stop() {} }; } });
  const pending = { id: 'a'.repeat(32), status: 'pending', phase: 'ready' };
  const joined = { id: 'b'.repeat(32), status: 'consumed', phase: 'closed', maintenance: { action: 'remove' } };
  const history = Array.from('cdef', char => ({ id: char.repeat(32), status: 'revoked', phase: 'closed' }));
  const snapshot = { state: 'ready', cells: [...history, joined, pending] };
  poll.onData(snapshot);
  assert.equal(summary.textContent, 'cellsCount2');
  const [waiting, invitation, archive] = list.children;
  assert.equal(archive.open, false);
  assert.equal(archive.children.length, 5);
  assert.equal(waiting.children.at(-2).disabled, true);
  assert.equal(waiting.children.at(-3).textContent, 'cellsRemovalHint');
  const cancel = invitation.children.at(-1);
  assert.equal(cancel.textContent, 'cellsCancel');
  await cancel.events.click();
  assert.deepEqual(calls, []);
  confirmed = true;
  await cancel.events.click();
  assert.deepEqual(calls, [pending.id]);
  assert.equal(action.textContent, 'cellsCancelled');
  poll.onData(snapshot);
  assert.equal(summary.textContent, 'cellsCount1');
  assert.equal(list.children.at(-1).children.length, 6);
  poll.onData({ state: 'ready', cells: [{ ...pending, status: 'consumed' }] });
  assert.equal(list.children[0].children.length, 2);
  assert.equal(list.children[0].children[1].textContent, 'cellsJoining');
});

test('revocation needs a separate confirmation and does not claim remote deletion', async () => {
  const action = element(), node = element(), list = element(), calls = [];
  let poll, confirmed = false;
  node.querySelector = selector => selector === '#cells-action-status' ? action : null;
  const context = { window: { confirm: () => confirmed }, document: { createElement: element } };
  vm.runInNewContext(script, context);
  context.window.awgCells({ api: { revokeCell: async id => calls.push(id) },
    node, list, summary: element(), translate: key => key,
    createPoller: options => { poll = options; return { start() {}, stop() {} }; } });
  const cell = { id: 'a'.repeat(32), status: 'consumed', phase: 'closed', maintenance: { action: 'remove' } };
  const snapshot = { state: 'ready', cells: [cell] };
  poll.onData(snapshot);
  const button = list.children[0].children.at(-1);
  assert.equal(button.textContent, 'cellsRevoke');
  await button.events.click();
  assert.deepEqual(calls, []);
  confirmed = true;
  await button.events.click();
  assert.deepEqual(calls, [cell.id]);
  assert.equal(action.textContent, 'cellsRevokedHere');
  poll.onData(snapshot);
  assert.equal(list.children[0].textContent, 'cellsEmpty');
});
