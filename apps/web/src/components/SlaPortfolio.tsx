import { STROOPS_PER_USDC } from "@slaguard/sdk";
import {
  CheckCircle2,
  Cloud,
  Package,
  RefreshCw,
  ShieldAlert,
  Thermometer,
  XCircle,
} from "lucide-react";
import { useState } from "react";
import { api, formatAsset, type DashboardStats, type SlaAgreement } from "../lib/api.ts";
import { signWithFreighter, type ConnectedWallet } from "../lib/wallet.ts";

interface SlaPortfolioProps {
  stats: DashboardStats | null;
  slas: SlaAgreement[];
  wallet: ConnectedWallet | null;
  tokenSymbol: string;
  onChanged: () => Promise<void>;
  onGoSimulator: () => void;
}

export function SlaPortfolio({
  stats,
  slas,
  wallet,
  tokenSymbol,
  onChanged,
  onGoSimulator,
}: SlaPortfolioProps) {
  const [busy, setBusy] = useState(false);
  const [topUpAmounts, setTopUpAmounts] = useState<Record<number, string>>({});
  const [error, setError] = useState<string | null>(null);

  const isOnChainMode = stats?.indexer.mode === "soroban-rpc";
  const enableDemoEndpoints = stats?.enableDemoEndpoints ?? false;
  const networkPassphrase = stats?.networkPassphrase ?? "Test SDF Network ; September 2015";
  const nowSec = Math.floor(Date.now() / 1000);

  const runOnChainOrSandbox = async (
    onChain: () => Promise<{ xdr: string }>,
    sandbox: () => Promise<unknown>,
  ) => {
    setBusy(true);
    setError(null);
    try {
      if (isOnChainMode) {
        if (!wallet || wallet.source !== "freighter") {
          throw new Error("Connect Freighter wallet to sign on-chain transactions");
        }
        const { xdr } = await onChain();
        const signedXdr = await signWithFreighter(xdr, networkPassphrase, wallet.address);
        await api.submitSignedTx(signedXdr);
      } else {
        await sandbox();
      }
      await onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Transaction failed");
    } finally {
      setBusy(false);
    }
  };

  const handleTopUp = (sla: SlaAgreement) => {
    const usdc = Number(topUpAmounts[sla.id] ?? "1000");
    if (!Number.isFinite(usdc) || usdc <= 0) {
      setError("Enter a positive top-up amount");
      return;
    }
    const amountStroops = (BigInt(Math.round(usdc)) * STROOPS_PER_USDC).toString();
    void runOnChainOrSandbox(
      () =>
        api.buildTopUpTx({
          provider: wallet?.address ?? sla.provider,
          slaId: sla.id,
          amountStroops,
        }),
      () => api.topUpSla(sla.id, amountStroops),
    );
  };

  const handleRelease = (sla: SlaAgreement, forceEnd = false) => {
    void runOnChainOrSandbox(
      () =>
        api.buildReleaseTx({
          provider: wallet?.address ?? sla.provider,
          slaId: sla.id,
        }),
      () => api.releaseCollateral(sla.id, forceEnd),
    );
  };

  const handleCancel = (sla: SlaAgreement) => {
    void runOnChainOrSandbox(
      () =>
        api.buildCancelTx({
          provider: wallet?.address ?? sla.provider,
          slaId: sla.id,
        }),
      () => api.cancelSla(sla.id),
    );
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
            {stats ? formatAsset(stats.totalCollateralStroops, tokenSymbol) : formatAsset(0, tokenSymbol)}
          </div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-5">
          <div className="text-xs text-slate-400">Automated Rebates Paid</div>
          <div className="mt-1 text-2xl font-semibold text-amber-400">
            {stats ? formatAsset(stats.totalRebatedStroops, tokenSymbol) : formatAsset(0, tokenSymbol)}
          </div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-5">
          <div className="text-xs text-slate-400">Remaining Protected Collateral</div>
          <div className="mt-1 text-2xl font-semibold text-emerald-400">
            {stats ? formatAsset(stats.remainingCollateralStroops, tokenSymbol) : formatAsset(0, tokenSymbol)}
          </div>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-300">
          {error}
        </div>
      )}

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
            Telemetry &amp; Attestations
          </button>
        </div>

        {slas.map((s) => {
          const Icon = metricIcon(s.metric_type);
          const col = Number(s.collateral);
          const reb = Number(s.rebated);
          const pct = col > 0 ? Math.min(100, Math.round((reb / col) * 100)) : 0;
          const canReleaseNormally = nowSec >= s.end_time + 86_400;
          const canCancel = s.status === "Active" && nowSec < s.start_time && BigInt(s.rebated) === 0n;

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
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="flex items-center rounded-md border border-slate-700 bg-slate-950">
                      <input
                        type="number"
                        min="1"
                        value={topUpAmounts[s.id] ?? "1000"}
                        onChange={(e) =>
                          setTopUpAmounts((prev) => ({ ...prev, [s.id]: e.target.value }))
                        }
                        className="w-20 bg-transparent px-2 py-1 text-xs text-white focus:outline-none"
                        aria-label="Top-up USDC amount"
                      />
                      <button
                        onClick={() => handleTopUp(s)}
                        disabled={busy}
                        className="inline-flex items-center gap-1 border-l border-slate-700 bg-slate-800 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-700"
                      >
                        <RefreshCw className="h-3 w-3" />
                        Top Up {tokenSymbol}
                      </button>
                    </div>

                    {canCancel && (
                      <button
                        onClick={() => handleCancel(s)}
                        disabled={busy}
                        className="inline-flex items-center gap-1 rounded-md border border-rose-500/30 bg-rose-500/10 px-2.5 py-1 text-xs text-rose-300 hover:bg-rose-500/20"
                      >
                        <XCircle className="h-3 w-3" />
                        Cancel SLA
                      </button>
                    )}

                    {canReleaseNormally ? (
                      <button
                        onClick={() => handleRelease(s, false)}
                        disabled={busy}
                        className="inline-flex items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-xs text-emerald-300 hover:bg-emerald-500/20"
                      >
                        <CheckCircle2 className="h-3 w-3" />
                        Release Collateral
                      </button>
                    ) : (
                      !isOnChainMode &&
                      enableDemoEndpoints && (
                        <button
                          onClick={() => handleRelease(s, true)}
                          disabled={busy}
                          className="inline-flex items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-xs text-emerald-300 hover:bg-emerald-500/20"
                        >
                          <CheckCircle2 className="h-3 w-3" />
                          Force Release (Sandbox)
                        </button>
                      )
                    )}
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
                    {formatAsset(s.collateral, tokenSymbol)}
                  </div>
                </div>
                <div>
                  <div className="text-slate-400">Rebated to Client</div>
                  <div className="mt-0.5 font-semibold text-amber-400">
                    {formatAsset(s.rebated, tokenSymbol)} ({pct}%)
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
