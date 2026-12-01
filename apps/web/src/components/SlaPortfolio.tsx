import { formatUsdc, STROOPS_PER_USDC } from "@slaguard/sdk";
import { CheckCircle2, Cloud, Package, RefreshCw, ShieldAlert, Thermometer } from "lucide-react";
import { useState } from "react";
import { api, type DashboardStats, type SlaAgreement } from "../lib/api.ts";

interface SlaPortfolioProps {
  stats: DashboardStats | null;
  slas: SlaAgreement[];
  onChanged: () => Promise<void>;
  onGoSimulator: () => void;
}

export function SlaPortfolio({
  stats,
  slas,
  onChanged,
  onGoSimulator,
}: SlaPortfolioProps) {
  const [busy, setBusy] = useState(false);

  const handleTopUp = async (id: number) => {
    setBusy(true);
    try {
      await api.topUpSla(id, (1000n * STROOPS_PER_USDC).toString());
      await onChanged();
    } finally {
      setBusy(false);
    }
  };

  const handleRelease = async (id: number) => {
    setBusy(true);
    try {
      await api.releaseCollateral(id, true);
      await onChanged();
    } finally {
      setBusy(false);
    }
  };

  const metricIcon = (m: SlaAgreement["metric_type"]) => {
    if (m === "CloudUptime") return Cloud;
    if (m === "ColdChainTemp") return Thermometer;
    return Package;
  };

  return (
    <div className="space-y-8">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-5">
          <div className="text-xs text-slate-400">Active SLA Contracts</div>
          <div className="mt-1 text-2xl font-semibold text-white">
            {stats?.activeSlas ?? 0}
          </div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-5">
          <div className="text-xs text-slate-400">Total Collateral Posted</div>
          <div className="mt-1 text-2xl font-semibold text-white">
            {stats ? formatUsdc(stats.totalCollateralStroops) : "$0.00"}
          </div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-5">
          <div className="text-xs text-slate-400">Automated Rebates Paid</div>
          <div className="mt-1 text-2xl font-semibold text-amber-400">
            {stats ? formatUsdc(stats.totalRebatedStroops) : "$0.00"}
          </div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-5">
          <div className="text-xs text-slate-400">Remaining Protected Collateral</div>
          <div className="mt-1 text-2xl font-semibold text-emerald-400">
            {stats ? formatUsdc(stats.remainingCollateralStroops) : "$0.00"}
          </div>
        </div>
      </div>

      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold text-white">
            B2B SLA Collateral Agreements
          </h2>
          <button
            onClick={onGoSimulator}
            className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-400"
          >
            <ShieldAlert className="h-3.5 w-3.5" />
            Simulate Breach
          </button>
        </div>

        {slas.map((s) => {
          const Icon = metricIcon(s.metric_type);
          const col = Number(s.collateral);
          const reb = Number(s.rebated);
          const pct = col > 0 ? Math.min(100, Math.round((reb / col) * 100)) : 0;

          return (
            <div
              key={s.id}
              className="rounded-xl border border-slate-800 bg-slate-900/60 p-5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <Icon className="h-4 w-4 text-amber-400" />
                  <span className="font-semibold text-white">
                    #{s.id} {s.title}
                  </span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-xs ${
                      s.status === "Active"
                        ? "bg-emerald-500/15 text-emerald-300"
                        : "bg-slate-800 text-slate-400"
                    }`}
                  >
                    {s.status}
                  </span>
                </div>
                {s.status === "Active" && (
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => handleTopUp(s.id)}
                      disabled={busy}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-700"
                    >
                      <RefreshCw className="h-3 w-3" />
                      +$1,000 Collateral
                    </button>
                    <button
                      onClick={() => handleRelease(s.id)}
                      disabled={busy}
                      className="inline-flex items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-xs text-emerald-300 hover:bg-emerald-500/20"
                    >
                      <CheckCircle2 className="h-3 w-3" />
                      Release Collateral
                    </button>
                  </div>
                )}
              </div>

              <div className="mt-3 grid grid-cols-2 gap-4 text-xs sm:grid-cols-4">
                <div>
                  <div className="text-slate-400">Threshold</div>
                  <div className="mt-0.5 font-medium text-white">{s.threshold_label}</div>
                </div>
                <div>
                  <div className="text-slate-400">Rebate Rate / Breach</div>
                  <div className="mt-0.5 font-medium text-amber-300">
                    {s.rebate_bps_per_unit / 100}% of collateral
                  </div>
                </div>
                <div>
                  <div className="text-slate-400">Posted Collateral</div>
                  <div className="mt-0.5 font-semibold text-white">
                    {formatUsdc(s.collateral)}
                  </div>
                </div>
                <div>
                  <div className="text-slate-400">Rebated to Client</div>
                  <div className="mt-0.5 font-semibold text-amber-400">
                    {formatUsdc(s.rebated)} ({pct}%)
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
