'use strict';

const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

for (const role of ['panel', 'main', 'cell']) {
  test(`${role} handles SIGTERM during startup, restart and forced interruption`,
    { skip: process.platform !== 'linux', timeout: 20000 }, async t => {
      const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'awg-stop-'));
      const read = async () => JSON.parse(await fs.readFile(path.join(cwd, '.reports', `report-${role}.json`)));
      let child;
      t.after(async () => {
        if (child?.exitCode === null && !child.signalCode) child.kill('SIGKILL');
        await fs.rm(cwd, { force: true, recursive: true });
      });

      for (const mode of ['early', 'normal', 'forced', 'restart']) {
        child = fork(path.join(__dirname, 'helpers/shutdown-service.js'), [role], { cwd });
        const exited = once(child, 'exit');
        const states = [];
        child.on('message', state => {
          states.push(state);
          if (state === 'starting' && mode === 'early') child.kill('SIGTERM');
          else if (state === 'starting' || state === 'terminating' && mode === 'early') child.send('continue');
          else if (state === 'ready' && mode !== 'early') child.kill(mode === 'forced' ? 'SIGKILL' : 'SIGTERM');
          else if (state === 'closing') {
            child.kill('SIGINT');
            child.send('continue');
          }
        });
        assert.deepEqual(await exited, mode === 'forced' ? [null, 'SIGKILL'] : [0, null]);
        const saved = await read();
        assert.equal(saved.running, mode === 'forced');
        assert.equal(states.filter(state => state === 'closing').length, mode === 'forced' ? 0 : 1);
        assert.deepEqual(saved.events.map(row => row.code), mode === 'restart' ? [`UNCLEAN_${role.toUpperCase()}_EXIT`] : []);
      }
    });
}
