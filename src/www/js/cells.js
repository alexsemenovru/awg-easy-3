'use strict';

window.awgCells = ({ api, node, summary, list, translate, createPoller, onClientsChanged = async () => {} }) => {
  let snapshot = null;
  let historyOpen = false;
  // The Main publishes a snapshot every 15 seconds. Do not re-enable a
  // completed action when the next poll still contains the previous state.
  const cancelled = new Set(), queued = new Set(), revoked = new Set();
  const issueButton = node.querySelector?.('#issue-cell');
  const actionStatus = node.querySelector?.('#cells-action-status');
  const invitationDialog = document.querySelector?.('#cell-invitation-dialog');
  const invitationCode = document.querySelector?.('#cell-invitation-code');
  const copyButton = document.querySelector?.('#copy-cell-invitation');
  const copyStatus = document.querySelector?.('#cell-copy-status');
  invitationDialog?.addEventListener('close', () => { invitationCode.value = ''; if (copyStatus) copyStatus.textContent = ''; });
  issueButton?.addEventListener('click', async () => {
    issueButton.disabled = true;
    actionStatus.textContent = '';
    try {
      const result = await api.issueCellInvitation();
      if (typeof result?.code !== 'string') throw new Error();
      invitationCode.value = result.code;
      invitationDialog.showModal();
      invitationCode.focus();
    } catch { actionStatus.textContent = translate('cellsInvitationError'); }
    finally { issueButton.disabled = false; }
  });
  copyButton?.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(invitationCode.value);
      if (copyStatus) copyStatus.textContent = translate('cellsCopied'); }
    catch { invitationCode.select(); if (copyStatus) copyStatus.textContent = translate('cellsCopyManual'); }
  });
  const render = () => {
    list.replaceChildren();
    if (!snapshot || snapshot.state === 'unavailable') {
      node.classList.add('hidden');
      return;
    }
    node.classList.remove('hidden');
    if (snapshot.state !== 'ready') {
      summary.textContent = translate('cellsStale');
      return;
    }
    const archived = cell => cell.status === 'revoked' && cell.phase === 'closed'
      || cancelled.has(cell.id) && cell.status === 'pending';
    const current = snapshot.cells.filter(cell => !archived(cell) && !revoked.has(cell.id));
    const history = snapshot.cells.filter(archived);
    summary.textContent = translate('cellsCount', { count: current.length });
    if (current.length === 0) {
      const empty = document.createElement('p');
      empty.textContent = translate('cellsEmpty');
      list.append(empty);
    }
    for (const cell of current) {
      const row = document.createElement('div');
      row.className = 'cell-row';
      const name = document.createElement('code');
      name.textContent = `#${cell.id.slice(0, 8)}`;
      const state = document.createElement('span');
      state.textContent = translate(cell.status === 'revoked' ? 'cellsRevoked'
        : cell.status === 'pending' ? 'cellsPending'
          : cell.phase === 'closed' ? 'cellsJoined' : 'cellsJoining');
      row.append(name, state);
      if (cell.status === 'pending' && cell.phase === 'ready') {
        const cancel = document.createElement('button');
        cancel.type = 'button'; cancel.className = 'danger';
        cancel.textContent = translate('cellsCancel');
        cancel.addEventListener('click', async () => {
          if (!window.confirm(translate('cellsCancelConfirm', { id: cell.id.slice(0, 8) }))) return;
          cancel.disabled = true;
          try {
            await api.cancelCellInvitation(cell.id);
            cancelled.add(cell.id);
            actionStatus.textContent = translate('cellsCancelled');
            render();
          } catch {
            actionStatus.textContent = translate('cellsCancelError');
            cancel.disabled = false;
          }
          await poller.start();
        });
        row.append(cancel);
      }
      if (cell.status === 'consumed' && cell.phase === 'closed') {
        const fresh = cell.control && Number.isSafeInteger(cell.control.receivedAt)
          && cell.control.receivedAt <= Date.now() + 30000 && Date.now() - cell.control.receivedAt <= 120000;
        const label = translate(!fresh || !cell.control.path ? 'cellsControlUnknown'
          : cell.control.path === 'technical' ? 'cellsControlTechnical' : 'cellsControlDirect');
        // Native disclosure remains usable with keyboard and touch, unlike
        // a hover-only title. Addresses, keys and client activity stay private.
        const details = document.createElement('details');
        details.className = 'cell-control';
        const caption = document.createElement('summary');
        caption.textContent = label;
        const explanation = document.createElement('p');
        explanation.textContent = translate('cellsControlHint');
        details.append(caption, explanation);
        if (cell.control?.receivedAt) {
          const received = document.createElement('p');
          received.textContent = translate('cellsLastControl', { time: new Date(cell.control.receivedAt).toLocaleString() });
          details.append(received);
        }
        row.append(details);
      }
      if (cell.settings) {
        const revision = document.createElement('span');
        revision.className = 'cell-revision';
        revision.textContent = translate('cellsRevision', {
          confirmed: cell.settings.confirmedRevision ?? '—',
          desired: cell.settings.desiredRevision ?? '—',
        });
        row.append(revision);
      }
      if (cell.backup?.generation) {
        const backup = document.createElement('span');
        backup.textContent = translate(cell.backup.confirmed ? 'backupCellConfirmed' : 'backupCellPending',
          { generation: cell.backup.generation });
        row.append(backup);
      }
      if (cell.status === 'consumed' && cell.phase === 'closed') {
        const pending = cell.maintenance?.action === 'remove' || queued.has(cell.id);
        if (pending) {
          const note = document.createElement('span');
          note.className = 'cell-removal-note';
          note.textContent = translate('cellsRemovalHint');
          row.append(note);
        }
        const button = document.createElement('button');
        button.type = 'button'; button.className = 'danger'; button.disabled = pending;
        button.textContent = translate(pending ? 'cellsRemoving' : 'cellsRemove');
        button.addEventListener('click', async () => {
          if (!window.confirm(translate('cellsRemoveConfirm', { id: cell.id.slice(0, 8), count: cell.affectedClients ?? '—' }))) return;
          button.disabled = true;
          try {
            const result = await api.removeCell(cell.id);
            actionStatus.textContent = translate(result?.completed ? 'cellsRemoved' : 'cellsRemoveQueued');
            button.textContent = translate('cellsRemoving');
            queued.add(cell.id);
            render();
            await poller.start();
          } catch { actionStatus.textContent = translate('cellsRemoveError'); button.disabled = false; }
          finally { await Promise.resolve().then(onClientsChanged).catch(() => {}); }
        });
        row.append(button);
        if (cell.maintenance?.action === 'remove' && !cell.maintenance.completed) {
          const revoke = document.createElement('button');
          revoke.type = 'button'; revoke.className = 'danger';
          revoke.textContent = translate('cellsRevoke');
          revoke.addEventListener('click', async () => {
            if (!window.confirm(translate('cellsRevokeConfirm', { id: cell.id.slice(0, 8) }))) return;
            revoke.disabled = true;
            try {
              await api.revokeCell(cell.id);
              revoked.add(cell.id);
              actionStatus.textContent = translate('cellsRevokedHere');
              render();
            } catch {
              actionStatus.textContent = translate('cellsRevokeError');
              revoke.disabled = false;
            }
            await Promise.resolve().then(onClientsChanged).catch(() => {});
            await poller.start();
          });
          row.append(revoke);
        }
      }
      list.append(row);
    }
    if (history.length) {
      const details = document.createElement('details');
      details.className = 'cell-history';
      details.open = historyOpen;
      details.addEventListener('toggle', () => { historyOpen = details.open; });
      const label = document.createElement('summary');
      label.textContent = translate('cellsHistory', { count: history.length });
      details.append(label);
      for (const cell of history) {
        const row = document.createElement('div');
        row.className = 'cell-row';
        row.textContent = '#' + cell.id.slice(0, 8) + ' · ' + translate('cellsRevoked');
        details.append(row);
      }
      list.append(details);
    }
  };
  const poller = createPoller({ load: signal => api.cellsInfo(signal), intervalMs: 30000,
    onData: data => {
      if (!data || !['ready', 'stale', 'unavailable'].includes(data.state)
        || !Array.isArray(data.cells)) throw new Error('Invalid Cell status');
      if (data.state === 'ready') {
        for (const cell of data.cells) {
          if (cell.status !== 'pending') cancelled.delete(cell.id);
          if (cell.status === 'revoked' || cell.maintenance?.action === 'remove') queued.delete(cell.id);
        }
      }
      snapshot = data;
      render();
    },
    onError: () => {
      snapshot = snapshot?.state === 'ready'
        ? { state: 'stale', cells: [] } : { state: 'unavailable', cells: [] };
      render();
    } });
  return Object.freeze({ start: () => poller.start(),
    stop: () => { poller.stop(); snapshot = null; historyOpen = false; cancelled.clear(); queued.clear(); revoked.clear(); if (actionStatus) actionStatus.textContent = ''; if (invitationDialog?.open) invitationDialog.close(); render(); },
    translate: render });
};
