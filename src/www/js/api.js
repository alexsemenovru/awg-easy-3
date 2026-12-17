'use strict';
window.awgApi = (() => {
  const request = async (url, options = {}) => {
    const response = await fetch(url, {
      credentials: 'same-origin', ...options,
      headers: options.body ? { 'Content-Type': 'application/json', ...(options.headers || {}) } : options.headers,
    });
    if (!response.ok) {
      let message = `Ошибка HTTP ${response.status}`;
      let code;
      try { const body = await response.json(); message = body.error || message; code = body.code; } catch {}
      const error = new Error(message);
      error.status = response.status;
      error.code = code;
      throw error;
    }
    return response.headers.get('content-type')?.includes('application/json') ? response.json() : response.text();
  };
  const json = (method, body) => ({ method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const clientPath = (id) => `/api/v1/clients/${encodeURIComponent(id)}`;
  return Object.freeze({
    session: (signal) => request('/api/v1/session', { signal, cache: 'no-store' }),
    login: (password, code) => request('/api/v1/session', json('POST', { password, code })),
    logout: () => request('/api/v1/session', json('DELETE')),
    clients: () => request('/api/v1/clients'),
    network: () => request('/api/v1/network'),
    geoInfo: (signal) => request('/api/v1/geoip', { signal, cache: 'no-store' }),
    diagnostics: (signal) => request('/api/v1/diagnostics', { signal }),
    cellsInfo: (signal) => request('/api/v1/cells', { signal, cache: 'no-store' }),
    issueCellInvitation: () => request('/api/v1/cells/invitations', { method: 'POST' }),
    cancelCellInvitation: id => request(`/api/v1/cells/invitations/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    revokeCell: id => request(`/api/v1/cells/${encodeURIComponent(id)}/access`, { method: 'DELETE' }),
    removeCell: id => request(`/api/v1/cells/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    createBackup: (password, code) => request('/api/v1/backups', json('POST', { password, code })),
    createClient: (input) => request('/api/v1/clients', json('POST', input)),
    updateClient: (id, changes) => request(clientPath(id), json('PATCH', changes)),
    deleteClient: (id) => request(clientPath(id), json('DELETE')),
    exportUrl: (id, format) => `${clientPath(id)}/export?format=${encodeURIComponent(format)}`,
    exportText: (id, format) => request(`${clientPath(id)}/export?format=${encodeURIComponent(format)}`),
    changePassword: (currentPassword, newPassword, code) => request('/api/v1/password', json('PUT', { currentPassword, newPassword, code })),
    beginTotp: (password, code) => request('/api/v1/totp/setup', json('POST', { password, code })),
    confirmTotp: (password, code) => request('/api/v1/totp/confirm', json('POST', { password, code })),
    setAuthMode: (mode, password, code, newPassword) => request('/api/v1/auth-mode', json('PUT', { mode, password, code, newPassword })),
  });
})();
