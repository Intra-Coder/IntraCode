/**
 * Preloaded into the pilot's Runners: the host looks idle. What else runs on
 * the machine must not decide whether a scenario meets a saturated Runner;
 * scenarios about pressure create it themselves.
 */
import os from "node:os";

/** Lets a scenario give one Runner a busy host on every platform. */
const busy = Number(process.env.PILOT_CPU_BUSY_PERCENT ?? 0) / 100;
const started = Date.now();
const real = os.cpus();
os.loadavg = () => [0, 0, 0];
os.cpus = () =>
  real.map((cpu) => {
    const elapsed = Date.now() - started;
    const user = elapsed * busy;
    return {
      ...cpu,
      times: { user, nice: 0, sys: 0, irq: 0, idle: elapsed - user },
    };
  });
