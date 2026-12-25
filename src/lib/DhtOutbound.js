'use strict';

const dgram = require('node:dgram');
const net = require('node:net');
const { EventEmitter } = require('node:events');
const { DhtBudgetSocket } = require('./DhtBudgetSocket');

// One connected socket per destination. No common bind, no listening port
// to advertise, no unbounded queue behind a busy or slow directory.
class OutboundSocket extends EventEmitter {
  constructor(allow) {
    super();
    if (typeof allow !== 'function') throw new TypeError('DHT destination policy required');
    this.allow = allow;
    this.peers = new Map();
    this.closed = false;
  }

  address() { return { family: 'IPv4', address: '0.0.0.0', port: 0 }; }
  bind() { throw new Error('DHT client cannot listen'); }

  send(bytes, offset, length, port, host, callback) {
    const reject = () => queueMicrotask(() => callback(new Error('DHT destination unavailable')));
    if (this.closed || !net.isIPv4(host) || !Number.isInteger(port)
      || port < 1 || port > 65535 || !this.allow(host, port)) return reject();
    const key = host + ':' + port;
    let entry = this.peers.get(key);
    if (!entry) {
      if (this.peers.size >= 64) return reject();
      const udp = dgram.createSocket('udp4');
      entry = { udp, pending: [], ready: false };
      this.peers.set(key, entry);
      udp.on('error', () => this.drop(key, entry));
      udp.on('message', (data, peer) => {
        if (entry.ready && this.peers.get(key) === entry
          && peer.address === host && peer.port === port) this.emit('message', data, peer);
      });
      entry.timer = setTimeout(() => this.drop(key, entry), 15000);
      entry.timer.unref();
      udp.connect(port, host, () => {
        if (this.peers.get(key) !== entry) return;
        entry.ready = true;
        for (const item of entry.pending.splice(0)) udp.send(item.data, item.callback);
      });
    }
    entry.timer.refresh();
    const data = bytes.subarray(offset, offset + length);
    if (entry.ready) entry.udp.send(data, callback);
    else if (entry.pending.length < 4) entry.pending.push({ data, callback });
    else reject();
  }

  drop(key, entry) {
    if (this.peers.get(key) !== entry) return;
    this.peers.delete(key);
    clearTimeout(entry.timer);
    entry.udp.close();
    for (const item of entry.pending) item.callback(new Error('DHT socket closed'));
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    for (const [key, entry] of this.peers) this.drop(key, entry);
    queueMicrotask(() => this.emit('close'));
  }
}

function createOutboundDht(DHT, { allow, verify, timeout, bootstrap = false }) {
  const socket = new DhtBudgetSocket({ socket: new OutboundSocket(allow) });
  const client = new DHT({ socket, bootstrap, verify, timeout,
    concurrency: 2, backgroundConcurrency: 1, maxTables: 64, maxValues: 128, maxPeers: 64 });
  // bittorrent-dht 11.0.12 delegates envelope construction to k-rpc-socket.
  // Set BEP 43's top-level flag after construction and suppress incoming
  // queries before they can populate the routing table or accept any PUT.
  const rpc = client._rpc?.socket;
  if (rpc?.socket !== socket || typeof rpc.send !== 'function' || rpc.listenerCount('query') !== 1) {
    client.destroy();
    throw new Error('Unsupported DHT client transport');
  }
  rpc.removeAllListeners('query');
  const send = rpc.send.bind(rpc);
  rpc.send = (peer, message, done) => {
    if (message.y !== 'q') return done?.();
    send(peer, { ...message, ro: 1 }, done);
  };
  return client;
}

module.exports = { createOutboundDht };
