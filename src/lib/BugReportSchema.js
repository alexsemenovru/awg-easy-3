'use strict';

const events = Object.freeze({
  PANEL_START_FAILED: ['panel', 'start', 'main'],
  PANEL_UNHANDLED: ['panel', 'request', 'main'],
  PANEL_BACKUP_FAILED: ['panel', 'backup', 'main'],
  GEOIP_REFRESH_FAILED: ['geoip', 'refresh', 'main'],
  MAIN_START_FAILED: ['control', 'start', 'main'],
  MAIN_RECONCILE_FAILED: ['control', 'reconcile', 'main'],
  CELL_START_FAILED: ['control', 'start', 'cell'],
  CELL_SYNC_FAILED: ['control', 'synchronize', 'cell'],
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
