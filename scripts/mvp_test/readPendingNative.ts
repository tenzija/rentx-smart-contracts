// scripts/readPendingNative.ts
import hre from "hardhat";

type Args = {
  marketplace: string;
  provider?: string;
  feeRecipient?: string;
  payer?: string;
  nonce?: string;
};

function parseArgs(argv: string[]): Args {
  const out: Args = { marketplace: "" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const key = a.slice(2);
    const val = argv[i + 1];
    if (!val || val.startsWith("--")) continue;
    (out as any)[key] = val;
    i++;
  }
  if (!out.marketplace) {
    throw new Error(
      "Missing --marketplace <address> (example: --marketplace 0xabc...)"
    );
  }
  return out;
}

function fmtEth(ethers: any, wei: bigint): string {
  return `${ethers.formatEther(wei)} ETH (${wei.toString()} wei)`;
}

async function main() {
  const { ethers } = hre;
  const args = parseArgs(process.argv.slice(2));

  // Minimal ABI (so we don't depend on generated types)
  const MARKETPLACE_ABI = [
    "function pending(address payee, address token) view returns (uint256)",
    "function nonceUsed(address payer, uint256 nonce) view returns (bool)",
  ] as const;

  const marketplace = new ethers.Contract(args.marketplace, MARKETPLACE_ABI, ethers.provider);

  const zero = ethers.ZeroAddress;

  const network = await ethers.provider.getNetwork();
  console.log("Network:", {
    name: network.name,
    chainId: network.chainId.toString(),
  });

  console.log("Marketplace:", args.marketplace);

  // Contract ETH balance
  const contractBal = await ethers.provider.getBalance(args.marketplace);
  console.log("Contract balance (native):", fmtEth(ethers, contractBal));

  // Pending: provider
  if (args.provider) {
    const p = await marketplace.pending(args.provider, zero) as bigint;
    console.log("Pending provider (native):", args.provider, "=>", fmtEth(ethers, p));
  } else {
    console.log("Pending provider (native): (skipped) pass --provider 0x...");
  }

  // Pending: feeRecipient
  if (args.feeRecipient) {
    const f = await marketplace.pending(args.feeRecipient, zero) as bigint;
    console.log("Pending feeRecipient (native):", args.feeRecipient, "=>", fmtEth(ethers, f));
  } else {
    console.log("Pending feeRecipient (native): (skipped) pass --feeRecipient 0x...");
  }

  // Optional sanity check: nonceUsed
  if (args.payer && args.nonce) {
    const nonce = BigInt(args.nonce);
    const used = await marketplace.nonceUsed(args.payer, nonce) as boolean;
    console.log(`nonceUsed(${args.payer}, ${nonce.toString()}):`, used);
  } else {
    console.log("nonceUsed: (optional) pass --payer 0x... --nonce <uint>");
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
