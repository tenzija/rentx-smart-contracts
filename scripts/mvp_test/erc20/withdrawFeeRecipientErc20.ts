//// npx hardhat run scripts/mvp_test/erc20/withdrawFeeRecipientErc20.ts --network sepolia
import hre from "hardhat";

function mustEnv(name: string): string {
  const v = (process.env[name] ?? "").trim();
  if (!v) throw new Error(`Missing env var ${name}`);
  return v;
}

function fmtUnits(ethers: any, amount: bigint, decimals: number): string {
  return `${ethers.formatUnits(amount, decimals)} (${amount.toString()} raw)`;
}

async function main() {
  // Hardhat v3: get ethers from the connected network object
  const { ethers } = await hre.network.connect();

  // Required
  const MARKETPLACE = mustEnv("MARKETPLACE");
  const FEE_RECIPIENT = mustEnv("FEE_RECIPIENT");
  const ERC20_TOKEN = mustEnv("TOKEN"); // e.g. USDC on Sepolia or your MockERC20 address
  const ERC20_DECIMALS = Number((process.env.ERC20_DECIMALS ?? "6").trim()); // default 6 for USDC-like
  const ERC20_SYMBOL = (process.env.ERC20_SYMBOL ?? "USDC").trim();

  const MARKETPLACE_ABI = [
    "function pending(address payee, address token) view returns (uint256)",
    "function withdraw(address token)",
    "event Withdrawal(address indexed payee, address indexed token, uint256 amount)",
  ] as const;

  const ERC20_ABI = [
    "function balanceOf(address owner) view returns (uint256)",
    "function decimals() view returns (uint8)", // optional, best-effort
    "function symbol() view returns (string)", // optional, best-effort
  ] as const;

  const mpRead = new ethers.Contract(MARKETPLACE, MARKETPLACE_ABI, ethers.provider);
  const erc20Read = new ethers.Contract(ERC20_TOKEN, ERC20_ABI, ethers.provider);

  const net = await ethers.provider.getNetwork();
  console.log("Network:", { name: net.name, chainId: net.chainId.toString() });
  console.log("Marketplace:", MARKETPLACE);
  console.log("FeeRecipient:", FEE_RECIPIENT);
  console.log("ERC20 token:", ERC20_TOKEN);

  // Sanity: ensure the signer is actually the feeRecipient (avoid accidental withdraw attempt)
  const feeSigner = await ethers.getSigner(FEE_RECIPIENT);
  const signerAddr = await feeSigner.getAddress();
  if (signerAddr.toLowerCase() !== FEE_RECIPIENT.toLowerCase()) {
    throw new Error(
      `Signer mismatch. Connected signer=${signerAddr} but FEE_RECIPIENT=${FEE_RECIPIENT}. ` +
        `On sepolia your hardhat.config.ts uses accounts=[SEPOLIA_PRIVATE_KEY]; ` +
        `set SEPOLIA_PRIVATE_KEY to the feeRecipient wallet's private key for this script.`,
    );
  }

  // Best-effort token metadata
  let decimals = ERC20_DECIMALS;
  let symbol = ERC20_SYMBOL;
  try {
    decimals = Number(await erc20Read.decimals());
  } catch {
    // ignore
  }
  try {
    symbol = String(await erc20Read.symbol());
  } catch {
    // ignore
  }

  const mp = mpRead.connect(feeSigner) as any;

  // Pre-state
  const pendingBefore = (await mpRead.pending(FEE_RECIPIENT, ERC20_TOKEN)) as bigint;
  console.log(`Pending feeRecipient (${symbol}) BEFORE:`, fmtUnits(ethers, pendingBefore, decimals));

  if (pendingBefore === 0n) {
    console.log("Nothing to withdraw (pending=0). Exiting.");
    return;
  }

  const feeTokenBalBefore = (await erc20Read.balanceOf(FEE_RECIPIENT)) as bigint;
  const contractTokenBalBefore = (await erc20Read.balanceOf(MARKETPLACE)) as bigint;

  console.log(`FeeRecipient ${symbol} balance BEFORE:`, fmtUnits(ethers, feeTokenBalBefore, decimals));
  console.log(`Contract ${symbol} balance BEFORE:`, fmtUnits(ethers, contractTokenBalBefore, decimals));

  // Withdraw
  const tx = await mp.withdraw(ERC20_TOKEN);
  console.log("withdraw(token) tx:", tx.hash);

  const receipt = await tx.wait();

  // Try to decode Withdrawal event amount (best-effort)
  let withdrawnAmount: bigint | null = null;
  try {
    for (const log of receipt.logs ?? []) {
      try {
        const parsed = mpRead.interface.parseLog(log);
        if (parsed?.name === "Withdrawal") {
          const payee = String(parsed.args?.payee ?? "");
          const token = String(parsed.args?.token ?? "");
          const amount = BigInt(parsed.args?.amount ?? 0);
          if (
            payee.toLowerCase() === FEE_RECIPIENT.toLowerCase() &&
            token.toLowerCase() === ERC20_TOKEN.toLowerCase()
          ) {
            withdrawnAmount = amount;
            break;
          }
        }
      } catch {
        // ignore non-matching logs
      }
    }
  } catch {
    // ignore
  }

  // Post-state
  const pendingAfter = (await mpRead.pending(FEE_RECIPIENT, ERC20_TOKEN)) as bigint;
  const feeTokenBalAfter = (await erc20Read.balanceOf(FEE_RECIPIENT)) as bigint;
  const contractTokenBalAfter = (await erc20Read.balanceOf(MARKETPLACE)) as bigint;

  console.log(`Pending feeRecipient (${symbol}) AFTER:`, fmtUnits(ethers, pendingAfter, decimals));
  console.log(`FeeRecipient ${symbol} balance AFTER:`, fmtUnits(ethers, feeTokenBalAfter, decimals));
  console.log(`Contract ${symbol} balance AFTER:`, fmtUnits(ethers, contractTokenBalAfter, decimals));

  if (withdrawnAmount !== null) {
    console.log(`Withdrawal event amount (${symbol}):`, fmtUnits(ethers, withdrawnAmount, decimals));
  } else {
    console.log("Withdrawal event amount: (could not parse; check tx in explorer)");
  }

  // Minimal correctness checks
  if (pendingAfter !== 0n) throw new Error("Expected pending AFTER to be 0");

  // For ERC20 withdraw, contract token balance should drop by exactly the withdrawn amount.
  if (withdrawnAmount !== null) {
    const drop = contractTokenBalBefore - contractTokenBalAfter;
    if (drop !== withdrawnAmount) {
      throw new Error(
        `Unexpected contract token balance drop. Expected ${withdrawnAmount.toString()} got ${drop.toString()}`,
      );
    }
    const gain = feeTokenBalAfter - feeTokenBalBefore;
    if (gain !== withdrawnAmount) {
      throw new Error(
        `Unexpected feeRecipient token gain. Expected ${withdrawnAmount.toString()} got ${gain.toString()}`,
      );
    }
  } else {
    // fallback checks if event parsing fails
    if (contractTokenBalAfter >= contractTokenBalBefore) {
      throw new Error("Expected contract token balance to decrease after withdrawal");
    }
    if (feeTokenBalAfter <= feeTokenBalBefore) {
      throw new Error("Expected feeRecipient token balance to increase after withdrawal");
    }
  }

  console.log(`✅ FeeRecipient ERC20 withdrawal complete (${symbol}).`);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
