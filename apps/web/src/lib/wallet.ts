export interface ConnectedWallet {
  address: string;
  source: "freighter" | "demo";
  networkPassphrase?: string;
}

interface FreighterApi {
  requestAccess?: () => Promise<{ address?: string; error?: string } | string>;
  getNetworkDetails?: () => Promise<{ networkPassphrase?: string }>;
  getNetwork?: () => Promise<string>;
  signTransaction?: (
    xdr: string,
    opts?: { networkPassphrase?: string; address?: string },
  ) => Promise<{ signedTxXdr?: string; error?: string } | string>;
}

// Valid deterministic StrKey from Keypair.fromRawEd25519Seed(Buffer.alloc(32, 0x11))
export const DEMO_PROVIDER_ADDRESS =
  "GDIEVMRSOQV3JKZ2CNUL2RQV4TTNAISKW4NAC25PQUQKGMWJO6DTOAE7";
export const DEMO_CLIENT_ADDRESS =
  "GCEEXCCX6TVKCYJ4MFIE3M2NJPVPGRSRPIHDDXR43XKNTNBADWOQWDYC";

export async function connectStellarWallet(): Promise<ConnectedWallet | null> {
  const w = window as unknown as { freighterApi?: FreighterApi };
  if (!w.freighterApi?.requestAccess) {
    return null;
  }
  const res = await w.freighterApi.requestAccess();
  if (typeof res === "object" && res?.error) {
    throw new Error(res.error);
  }
  const addr = typeof res === "string" ? res : res?.address;
  if (!addr) return null;

  let networkPassphrase: string | undefined;
  try {
    const details = await w.freighterApi.getNetworkDetails?.();
    networkPassphrase = details?.networkPassphrase;
  } catch {
    // Ignore optional network details failure
  }
  return { address: addr, source: "freighter", networkPassphrase };
}

export function connectDemoWallet(address = DEMO_PROVIDER_ADDRESS): ConnectedWallet {
  return { address, source: "demo" };
}

export async function signWithFreighter(
  xdr: string,
  networkPassphrase: string,
  address?: string,
): Promise<string> {
  const w = window as unknown as { freighterApi?: FreighterApi };
  if (!w.freighterApi?.signTransaction) {
    throw new Error("Freighter wallet extension is not available to sign transactions");
  }
  const res = await w.freighterApi.signTransaction(xdr, {
    networkPassphrase,
    address,
  });
  if (typeof res === "string") {
    return res;
  }
  if (res?.error) {
    throw new Error(res.error);
  }
  if (!res?.signedTxXdr) {
    throw new Error("Freighter did not return signed transaction XDR");
  }
  return res.signedTxXdr;
}

export function shortAddress(addr: string): string {
  if (addr.length <= 14) return addr;
  return `${addr.slice(0, 6)}...${addr.slice(-6)}`;
}
