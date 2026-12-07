// A stand-in for the server under the supervisor (tests/unit/supervisor.test.js):
// it records how it was started, then does what FAKE_SERVER_PLAN says for
// this run — one word per run, in order: exit codes, "hang", "stay" (beat
// until told to stop, by a signal or by the supervisor), "restart" (ask to be
// started again), "nostart" (die before saying it is ready). Whatever ends a
// run that stays is recorded too.

import fs from 'node:fs';
import { listenToSupervisor, startHeartbeat, tellSupervisor } from '../../src/server/supervised.ts';

const run = Number(process.env.LIGHTSHOW_RESTARTS) || 0;
const plan = (process.env.FAKE_SERVER_PLAN || '0').split(',');
const step = plan[Math.min(run, plan.length - 1)];

fs.appendFileSync(process.env.FAKE_SERVER_RECORD, `${JSON.stringify({
  run,
  recover: process.env.LIGHTSHOW_RECOVER,
  lastExit: process.env.LIGHTSHOW_LAST_EXIT ? JSON.parse(process.env.LIGHTSHOW_LAST_EXIT).reason : null,
  execArgv: process.execArgv,
  pid: process.pid,
})}\n`);

if (step === 'nostart') process.exit(1);
// FAKE_SERVER_SPEAKS=orphaned: the run says nothing until its supervisor is gone, as a server does
// that was still starting when the supervisor died.
if (process.env.FAKE_SERVER_SPEAKS === 'orphaned') {
  const under = process.ppid;
  const nap = new Int32Array(new SharedArrayBuffer(4));
  for (const giveUp = Date.now() + 5000; process.ppid === under && Date.now() < giveUp;) Atomics.wait(nap, 0, 0, 5);
}
// Ready and the beat go out as the server's own do (src/server/supervised.ts).
const stopBeat = startHeartbeat(undefined, 50);

if (step === 'hang') {
  stopBeat();
  for (;;) { /* the main thread stuck */ }
} else if (step === 'stay') {
  const end = (how) => {
    stopBeat();
    fs.appendFileSync(process.env.FAKE_SERVER_RECORD, `${JSON.stringify({ ended: how })}\n`);
    process.exit(0);
  };
  process.on('SIGTERM', () => end('SIGTERM'));
  listenToSupervisor({ stop: (signal) => end(`asked (${signal})`), gone: () => end('the supervisor has gone') });
} else if (step === 'restart') {
  tellSupervisor({ type: 'restart', reason: 'a setting' });
  setTimeout(() => process.exit(75), 20);
} else {
  setTimeout(() => process.exit(Number(step)), 30);
}
