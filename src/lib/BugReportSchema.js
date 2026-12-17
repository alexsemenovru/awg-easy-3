'use strict';

const events = Object.freeze({
  PANEL_START_FAILED: ['panel', 'start', 'main'],
  PANEL_STATE_FAILED: ['panel', 'load-state', 'main'],
  PANEL_GEO_FAILED: ['panel', 'geo-start', 'main'],
  PANEL_CONFIG_FAILED: ['panel', 'build-config', 'main'],
  PANEL_RUNTIME_FAILED: ['panel', 'apply-runtime', 'main'],
  PANEL_DISCOVERY_FAILED: ['panel', 'discovery', 'main'],
  PANEL_HTTP4_FAILED: ['panel', 'listen-v4', 'main'],
  PANEL_HTTP6_FAILED: ['panel', 'listen-v6', 'main'],
  PANEL_UNHANDLED: ['panel', 'request', 'main'],
  PANEL_BACKUP_FAILED: ['panel', 'backup', 'main'],
  GEOIP_REFRESH_FAILED: ['geoip', 'refresh', 'main'],
  MAIN_START_FAILED: ['control', 'start', 'main'],
  // Keep the original code for queued packets and existing 30-day summaries.
  MAIN_RECONCILE_FAILED: ['control', 'reconcile', 'main'],
  MAIN_LOCK_BUSY: ['control', 'installation-lock', 'main'],
  MAIN_MAINTENANCE_FAILED: ['control', 'maintenance', 'main'],
  MAIN_INVENTORY_FAILED: ['control', 'inventory', 'main'],
  MAIN_JOIN_FAILED: ['control', 'join', 'main'],
  MAIN_SETTINGS_FAILED: ['control', 'initial-settings', 'main'],
  MAIN_DATA_OFFER_FAILED: ['control', 'data-offer', 'main'],
  MAIN_DATA_LINK_FAILED: ['control', 'data-link', 'main'],
  MAIN_ASSIGNMENTS_FAILED: ['control', 'assignments', 'main'],
  MAIN_ROUTING_VIEWS_FAILED: ['control', 'routing-views', 'main'],
  MAIN_ROUTING_APPLY_FAILED: ['control', 'routing-apply', 'main'],
  MAIN_CONTROL_FAILED: ['control', 'control-listener', 'main'],
  MAIN_RECONCILE_PROLONGED: ['control', 'unresolved-60s', 'main'],
  MAIN_RECONCILE_RECOVERED_SHORT: ['control', 'recovered-under-60s', 'main'],
  MAIN_RECONCILE_RECOVERED_LONG: ['control', 'recovered-after-60s', 'main'],
  CELL_START_FAILED: ['control', 'start', 'cell'],
  CELL_SYNC_FAILED: ['control', 'synchronize', 'cell'],
  CELL_LOCK_BUSY: ['control', 'installation-lock', 'cell'],
  CELL_CONTROL_FAILED: ['control', 'control-path', 'cell'],
  CELL_SETTINGS_FAILED: ['control', 'settings', 'cell'],
  CELL_DATA_FAILED: ['control', 'data-link', 'cell'],
  CELL_ROUTING_FAILED: ['control', 'routing', 'cell'],
  CELL_SYNC_RECOVERED: ['control', 'sync-recovered', 'cell'],
  UNCLEAN_PANEL_EXIT: ['panel', 'exit', 'main'],
  UNCLEAN_MAIN_EXIT: ['control', 'exit', 'main'],
  UNCLEAN_CELL_EXIT: ['control', 'exit', 'cell'],
});
const families = new Set(['alpine', 'altlinux', 'arch', 'astralinux', 'centos', 'debian', 'fedora',
  'nixos', 'opensuse-leap', 'opensuse-tumbleweed', 'ol', 'rhel', 'rocky', 'almalinux', 'ubuntu', 'other']);
const version = /^(?:0|[1-9]\d{0,2})(?:\.(?:0|\d{1,2})){0,2}$/;
const panelVersion = /^\d{1,3}\.\d{1,3}\.\d{1,3}(?:-rc\.\d{1,3})?$/;
const packetId = /^[a-f0-9]{32}$/;
const maxEvents = 24;
const maxCount = 10000;
const maxBytes = 8192;

const hasShape = (value, fields) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field));

function validEvent(row) {
  if (!hasShape(row, ['code', 'component', 'phase', 'role', 'panel', 'awg', 'os', 'osVersion', 'count'])
    || typeof row.code !== 'string' || !Object.hasOwn(events, row.code)) return false;
  const [component, phase, role] = events[row.code];
  return row.component === component && row.phase === phase && row.role === role
    && typeof row.panel === 'string' && panelVersion.test(row.panel) && row.awg === '3.x'
    && families.has(row.os) && typeof row.osVersion === 'string'
    && (row.osVersion === 'unknown' || row.os !== 'other' && version.test(row.osVersion))
    && Number.isSafeInteger(row.count) && row.count > 0 && row.count <= maxCount;
}

function validPacket(packet) {
  return hasShape(packet, ['version', 'id', 'events']) && packet.version === 1
    && typeof packet.id === 'string' && packetId.test(packet.id)
    && Array.isArray(packet.events) && packet.events.length > 0 && packet.events.length <= maxEvents
    && packet.events.every(validEvent);
}

function osRelease(text) {
  const read = key => text.match(new RegExp(`^${key}=["']?([a-z0-9.-]+)["']?\\r?$`, 'm'))?.[1];
  const os = families.has(read('ID')) ? read('ID') : 'other';
  const release = read('VERSION_ID');
  return { os, osVersion: os !== 'other' && version.test(release ?? '') ? release : 'unknown' };
}

module.exports = { events, maxEvents, maxCount, maxBytes, packetId, validEvent, validPacket, osRelease };
