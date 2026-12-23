import type {
  CapacityPolicy,
  CapacityStage,
  CapacityStageAssessment,
  CapacityStageValues,
  EffectiveCapacity,
  RunnerSnapshot,
} from "./types";
import { unavailableSignals } from "./signals";

interface StageProfile {
  concurrencyFactor: number;
  marginFactor: number;
}

const STAGE_PROFILES: Record<CapacityStage, StageProfile> = {
  normal: { concurrencyFactor: 1, marginFactor: 1 },
  attention: { concurrencyFactor: 0.75, marginFactor: 1.01 },
  pressure: { concurrencyFactor: 0.5, marginFactor: 1.5 },
  critical: { concurrencyFactor: 0.25, marginFactor: 2 },
  recovery: { concurrencyFactor: 0.25, marginFactor: 1.5 },
  emergency: { concurrencyFactor: 0, marginFactor: 2 },
};

function scaleUp(value: number, factor: number): number {
  if (factor === 1) return value;
  return Number((value * factor).toFixed(2));
}

function scaleDown(value: number, factor: number): number {
  if (factor === 1) return value;
  return Number((value / factor).toFixed(4));
}

export function effectiveCapacityForStage(
  stage: CapacityStage,
  policy: CapacityPolicy,
): EffectiveCapacity {
  const profile = STAGE_PROFILES[stage];
  const effectiveMargins: CapacityPolicy = {
    ...policy,
    maxConcurrentRuns:
      stage === "emergency"
        ? 0
        : Math.max(
            1,
            Math.floor(policy.maxConcurrentRuns * profile.concurrencyFactor),
          ),
    minFreeDiskMb: scaleUp(policy.minFreeDiskMb, profile.marginFactor),
    minFreeMemoryMb: scaleUp(policy.minFreeMemoryMb, profile.marginFactor),
    diskReserveMb: scaleUp(policy.diskReserveMb, profile.marginFactor),
    memoryReserveMb: scaleUp(policy.memoryReserveMb, profile.marginFactor),
    maxLoadPerCpu: scaleDown(policy.maxLoadPerCpu, profile.marginFactor),
  };
  return {
    stage,
    effectiveMaxConcurrentRuns: effectiveMargins.maxConcurrentRuns,
    effectiveMargins,
    blocked: stage === "emergency",
  };
}

function stageValues(
  snapshot: RunnerSnapshot,
  policy: CapacityPolicy,
): CapacityStageValues {
  const cpuCount = snapshot.cpuCount ?? null;
  const load1 = snapshot.load1 ?? null;
  return {
    freeDiskMb: snapshot.freeDiskMb ?? null,
    availableMemoryMb: snapshot.availableMemoryMb ?? null,
    cpuCount,
    load1,
    loadPerCpu:
      cpuCount !== null && cpuCount > 0 && load1 !== null
        ? Number((load1 / cpuCount).toFixed(4))
        : null,
    cpuUsagePercent: snapshot.cpuUsagePercent ?? null,
    memoryPressure: snapshot.memoryPressure ?? null,
    activeRuns: snapshot.activeRuns,
    minFreeDiskMb: policy.minFreeDiskMb,
    diskReserveMb: policy.diskReserveMb,
    minFreeMemoryMb: policy.minFreeMemoryMb,
    memoryReserveMb: policy.memoryReserveMb,
    maxLoadPerCpu: policy.maxLoadPerCpu,
    maxConcurrentRuns: policy.maxConcurrentRuns,
    dependencies: snapshot.dependencies ?? [],
    unavailableSignals: unavailableSignals(snapshot),
  };
}

const STAGE_SEVERITY: Record<CapacityStage, number> = {
  normal: 0,
  attention: 1,
  pressure: 2,
  critical: 3,
  recovery: 3,
  emergency: 4,
};

const REQUIRED_SIGNALS = ["cpu", "load", "memory", "disk"] as const;

export function evaluateCapacityStage(
  input: {
    snapshot: RunnerSnapshot;
    policy: CapacityPolicy;
    previousStage?: CapacityStage;
    recoveryVerified?: boolean;
  },
): CapacityStageAssessment {
  const { snapshot, policy } = input;
  const previousStage = input.previousStage ?? "normal";
  const values = stageValues(snapshot, policy);
  const reasons: string[] = [];
  const stageState: { value: CapacityStage } = { value: "normal" };
  const raise = (stage: CapacityStage, reason: string) => {
    if (STAGE_SEVERITY[stage] > STAGE_SEVERITY[stageState.value])
      stageState.value = stage;
    reasons.push(reason);
  };

  for (const signal of REQUIRED_SIGNALS) {
    if (values.unavailableSignals.includes(signal)) {
      raise("critical", `signal not measured: ${signal}`);
    }
  }

  for (const dependency of values.dependencies) {
    const detail = dependency.detail ? ` (${dependency.detail})` : "";
    if (dependency.status === "unavailable") {
      raise(
        "emergency",
        `dependency unavailable: ${dependency.name}${detail}`,
      );
    } else if (dependency.status === "degraded") {
      raise(
        "emergency",
        `dependency degraded: ${dependency.name}${detail}`,
      );
    }
  }

  const loadPerCpu = values.loadPerCpu;
  if (loadPerCpu !== null) {
    if (loadPerCpu > policy.maxLoadPerCpu * 1.5) {
      raise(
        "critical",
        `cpu critical: load/cpu ${loadPerCpu.toFixed(2)} exceeds ${(policy.maxLoadPerCpu * 1.5).toFixed(2)}`,
      );
    } else if (loadPerCpu > policy.maxLoadPerCpu) {
      raise(
        "pressure",
        `cpu pressure: load/cpu ${loadPerCpu.toFixed(2)} exceeds ${policy.maxLoadPerCpu.toFixed(2)}`,
      );
    } else if (loadPerCpu > policy.maxLoadPerCpu * 0.75) {
      raise(
        "attention",
        `cpu attention: load/cpu ${loadPerCpu.toFixed(2)} exceeds ${(policy.maxLoadPerCpu * 0.75).toFixed(2)}`,
      );
    }
  }

  if (values.cpuUsagePercent !== null) {
    if (values.cpuUsagePercent >= 95) {
      raise("critical", `cpu usage critical: ${values.cpuUsagePercent}%`);
    } else if (values.cpuUsagePercent >= 85) {
      raise("pressure", `cpu usage pressure: ${values.cpuUsagePercent}%`);
    } else if (values.cpuUsagePercent >= 65) {
      raise("attention", `cpu usage attention: ${values.cpuUsagePercent}%`);
    }
  }

  if (values.memoryPressure === "critical") {
    raise("critical", "memory pressure signal critical");
  } else if (values.memoryPressure === "warning") {
    raise("pressure", "memory pressure signal warning");
  }
  if (values.availableMemoryMb !== null) {
    const available = values.availableMemoryMb;
    if (available <= 0 || available < policy.minFreeMemoryMb) {
      raise(
        "critical",
        `memory critical: available ${available} MiB below ${policy.minFreeMemoryMb} MiB`,
      );
    } else if (available < policy.minFreeMemoryMb + policy.memoryReserveMb) {
      raise(
        "pressure",
        `memory pressure: available ${available} MiB below ${policy.minFreeMemoryMb + policy.memoryReserveMb} MiB`,
      );
    } else if (
      available <
      policy.minFreeMemoryMb * 2 + policy.memoryReserveMb
    ) {
      raise(
        "attention",
        `memory attention: available ${available} MiB below ${policy.minFreeMemoryMb * 2 + policy.memoryReserveMb} MiB`,
      );
    }
  }

  if (values.freeDiskMb !== null) {
    const free = values.freeDiskMb;
    if (free <= 0) {
      raise("critical", `disk critical: free ${free} MiB`);
    } else if (free < policy.minFreeDiskMb) {
      raise(
        "pressure",
        `disk pressure: free ${free} MiB below ${policy.minFreeDiskMb} MiB`,
      );
    } else if (free < policy.minFreeDiskMb + policy.diskReserveMb) {
      raise(
        "attention",
        `disk attention: free ${free} MiB below ${policy.minFreeDiskMb + policy.diskReserveMb} MiB`,
      );
    }
  }

  const DEFAULT_REASON = "capacity metrics within policy";
  const metricReasons = reasons.length ? reasons : [DEFAULT_REASON];
  const baseStage = stageState.value;
  let stage: CapacityStage = baseStage;
  let finalReasons = metricReasons;
  let verificationAccepted = false;

  if (baseStage === "emergency") {
    stage = "emergency";
  } else if (previousStage === "emergency") {
    stage = "recovery";
    finalReasons = [
      "emergency cleared; recovery requires verification",
      ...metricReasons.filter((reason) => reason !== DEFAULT_REASON),
    ];
  } else if (previousStage === "recovery") {
    if (input.recoveryVerified === true && baseStage === "normal") {
      stage = "normal";
      verificationAccepted = true;
      finalReasons = ["recovery verified"];
    } else if (input.recoveryVerified === true) {
      stage = "recovery";
      finalReasons = [
        "recovery verification requires healthy metrics",
        ...metricReasons.filter((reason) => reason !== DEFAULT_REASON),
      ];
    } else {
      stage = "recovery";
      finalReasons = [
        "recovery requires verification",
        ...metricReasons.filter((reason) => reason !== DEFAULT_REASON),
      ];
    }
  }

  const effective = effectiveCapacityForStage(stage, policy);
  return {
    ...effective,
    baseStage,
    previousStage,
    transitioned: previousStage !== stage,
    reasons: finalReasons,
    values,
    recoveryRequired: stage === "recovery",
    verificationAccepted,
  };
}
