import { signBreachAttestation, type SignedBreachAttestation } from "@slaguard/sdk";
import type { AppConfig } from "./config.js";
import type { SlaRow, SlaStore, TelemetryProbeRow } from "./db.js";

export function isThresholdBreached(
  metricType: SlaRow["metric_type"],
  thresholdBps: number,
  observedValue: bigint,
): boolean {
  const threshold = BigInt(thresholdBps);
  if (metricType === "CloudUptime" || metricType === "CustomBelow") {
    return observedValue < threshold;
  }
  return observedValue > threshold;
}

export interface TelemetryProbe {
  slaId: number;
  url: string;
}

export class TelemetryOracleWorker {
  private timer: NodeJS.Timeout | null = null;
  private started = false;
  private probes: TelemetryProbe[] = [];

  constructor(
    private readonly store: SlaStore,
    private readonly config: AppConfig,
    private readonly onAttestation: (
      sla: SlaRow,
      att: SignedBreachAttestation,
    ) => Promise<{ status: number; body: unknown }>,
  ) {}

  private ensureTimer(): void {
    if (!this.started || this.timer || this.probes.length === 0) return;
    this.timer = setInterval(() => {
      void this.pollProbes();
    }, this.config.telemetryPollMs);
  }

  registerProbe(slaId: number, url: string): TelemetryProbeRow {
    const row = this.store.upsertProbe(slaId, url);
    this.probes = this.probes.filter((p) => p.slaId !== slaId);
    this.probes.push({ slaId, url });
    this.ensureTimer();
    return row;
  }

  removeProbe(slaId: number): boolean {
    this.probes = this.probes.filter((p) => p.slaId !== slaId);
    return this.store.deleteProbe(slaId);
  }

  listProbes(): TelemetryProbeRow[] {
    return this.store.listProbes();
  }

  start(): void {
    this.started = true;
    this.probes = this.store.listProbes().map((p) => ({ slaId: p.sla_id, url: p.url }));
    this.ensureTimer();
  }

  stop(): void {
    this.started = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async evaluateAndAttest(
    slaId: number,
    observedValue: bigint,
    breachUnits = 1,
  ): Promise<{
    breached: boolean;
    attestation?: SignedBreachAttestation;
    result?: { status: number; body: unknown };
  }> {
    const sla = this.store.getSla(slaId);
    if (!sla) {
      return { breached: false, result: { status: 404, body: { error: "SLA not found" } } };
    }
    if (!isThresholdBreached(sla.metric_type, sla.threshold_bps, observedValue)) {
      return { breached: false };
    }

    const oracle = this.store.getOracle(sla.oracle_id);
    const privKey =
      this.config.oraclePrivateKeys[sla.oracle_id] ||
      this.config.oraclePrivateKey ||
      oracle?.privkey_demo;
    if (!privKey) {
      return {
        breached: true,
        result: { status: 400, body: { error: "No oracle signing key configured" } },
      };
    }

    const nextNonce = sla.last_nonce + 1;
    const now = Math.floor(Date.now() / 1000);
    const attestation = await signBreachAttestation(
      {
        domainId: this.config.domainId,
        slaId: sla.id,
        breachUnits,
        observedValue,
        nonce: nextNonce,
        attestedAt: now,
      },
      privKey,
    );

    const result = await this.onAttestation(sla, attestation);
    return { breached: true, attestation, result };
  }

  async pollProbes(): Promise<void> {
    for (const probe of this.probes) {
      try {
        const res = await fetch(probe.url);
        if (!res.ok) continue;
        const data = (await res.json()) as { observedValue?: string | number; breachUnits?: number };
        if (data.observedValue !== undefined) {
          await this.evaluateAndAttest(
            probe.slaId,
            BigInt(data.observedValue),
            data.breachUnits ?? 1,
          );
        }
      } catch {
        // Ignore transient probe errors
      }
    }
  }
}
