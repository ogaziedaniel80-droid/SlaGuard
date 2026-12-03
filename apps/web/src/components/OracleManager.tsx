import { generateOracleKeypair } from "@slaguard/sdk";
import { KeyRound, PlusCircle, Radio } from "lucide-react";
import { useState } from "react";
import { api, type Oracle } from "../lib/api.ts";
import { signWithFreighter, type ConnectedWallet } from "../lib/wallet.ts";

interface OracleManagerProps {
  oracles: Oracle[];
  wallet: ConnectedWallet | null;
  isOnChainMode: boolean;
  networkPassphrase: string;
  onChanged: () => Promise<void>;
}

export function OracleManager({
  oracles,
  wallet,
  isOnChainMode,
  networkPassphrase,
  onChanged,
}: OracleManagerProps) {
  const [name, setName] = useState("");
  const [category, setCategory] = useState("CloudUptime");
  const [pubkey, setPubkey] = useState("");
  const [generatedPrivkey, setGeneratedPrivkey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const handleGenerate = async () => {
    const kp = await generateOracleKeypair();
    setPubkey(kp.publicKeyHex);
    setGeneratedPrivkey(kp.privateKeyHex);
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    setErrMsg(null);
    try {
      if (isOnChainMode) {
        if (!wallet || wallet.source !== "freighter") {
          throw new Error("Connect Freighter wallet to register an oracle on-chain");
        }
        const { xdr } = await api.buildRegisterOracleTx({
          owner: wallet.address,
          name,
          category,
          pubkey,
        });
        const signedXdr = await signWithFreighter(xdr, networkPassphrase, wallet.address);
        const submitted = await api.submitSignedTx(signedXdr);
        setMsg(`Oracle registered on-chain! Tx: ${submitted.hash}`);
      } else {
        await api.registerOracle({ name, category, pubkey });
        setMsg("Oracle registered in sandbox.");
      }
      setName("");
      setPubkey("");
      await onChanged();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : "Failed to register oracle");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid gap-8 lg:grid-cols-5">
      <form
        onSubmit={handleRegister}
        className="space-y-4 rounded-xl border border-slate-800 bg-slate-900/60 p-6 lg:col-span-2"
      >
        <div className="flex items-center gap-2">
          <Radio className="h-5 w-5 text-amber-400" />
          <h2 className="text-base font-semibold text-white">
            Register Telemetry Oracle
          </h2>
        </div>

        <div>
          <label className="block text-xs text-slate-300">Oracle Name</label>
          <input
            required
            placeholder="e.g. Datadog EU Uptime Feed"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
          />
        </div>

        <div>
          <label className="block text-xs text-slate-300">Metric Category</label>
          <select
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
          >
            <option value="CloudUptime">CloudUptime</option>
            <option value="ColdChainTemp">ColdChainTemp</option>
            <option value="FreightDelivery">FreightDelivery</option>
          </select>
        </div>

        <div>
          <div className="flex items-center justify-between">
            <label className="block text-xs text-slate-300">
              Ed25519 Public Key (64 hex chars)
            </label>
            <button
              type="button"
              onClick={handleGenerate}
              className="inline-flex items-center gap-1 text-[11px] text-amber-400 hover:text-amber-300"
            >
              <KeyRound className="h-3 w-3" />
              Generate Keypair
            </button>
          </div>
          <input
            required
            value={pubkey}
            onChange={(e) => setPubkey(e.target.value)}
            placeholder="32-byte hex pubkey"
            className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white"
          />
        </div>

        {generatedPrivkey && (
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-[11px] text-amber-200">
            <div className="font-semibold">Save Private Key (shown once):</div>
            <code className="mt-1 block break-all font-mono">{generatedPrivkey}</code>
          </div>
        )}

        <button
          type="submit"
          disabled={busy}
          className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-amber-500 px-4 py-2.5 text-sm font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
        >
          <PlusCircle className="h-4 w-4" />
          {isOnChainMode ? "Sign & Register On-Chain" : "Register Oracle"}
        </button>

        {msg && <p className="text-xs text-emerald-300">{msg}</p>}
        {errMsg && <p className="text-xs text-rose-300">{errMsg}</p>}
      </form>

      <div className="rounded-xl border border-slate-800 bg-slate-900/60 lg:col-span-3">
        <div className="border-b border-slate-800 px-5 py-4">
          <h3 className="text-sm font-semibold text-white">Registered Telemetry Oracles</h3>
        </div>
        <div className="divide-y divide-slate-800/80">
          {oracles.map((o) => (
            <div key={o.id} className="px-5 py-4 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-white">
                  #{o.id} {o.name}
                </span>
                <span
                  className={`rounded-full px-2 py-0.5 ${
                    o.active
                      ? "bg-emerald-500/15 text-emerald-300"
                      : "bg-slate-800 text-slate-400"
                  }`}
                >
                  {o.active ? "Active" : "Inactive"} · {o.category}
                </span>
              </div>
              <div className="mt-1.5 font-mono text-[11px] text-slate-400 break-all">
                pubkey: {o.pubkey}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
