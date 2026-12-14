'use strict';

// Docker can request shutdown before startup has finished. Let initialization
// settle before closing resources, and share one shutdown across both signals.
function onServiceShutdown(starting, close) {
  let stopping = false;
  function shutdown() {
    if (stopping) return;
    stopping = true;
    // The caller handles startup failures, including the diagnostic marker.
    starting.then(close, () => {}).catch(() => { process.exitCode = 1; });
  }
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

module.exports = { onServiceShutdown };
