// ----- helpers (same pattern as your example) -----
const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms));

function envStr(key: string, fallback: string) {
  const v = process.env[key];
  return v === undefined || v === null || v === "" ? fallback : v;
}

function getEnvAddress(ethers: any, ...keys: string[]) {
  for (const k of keys) {
    const v = process.env[k];
    if (v && ethers.isAddress(v)) return v;
  }
  return null;
}

async function legacyFeeOverrides(ethers: any) {
  // Ethers v6: prefer feeData; fall back to a small gasPrice.
  const feeData = await ethers.provider.getFeeData().catch(() => null);

  const envGwei = process.env.SPROUTLY_GAS_PRICE_GWEI;
  const gasPrice =
    envGwei ? ethers.parseUnits(envGwei, "gwei") : feeData?.gasPrice ?? ethers.parseUnits("2", "gwei");

  // Force legacy (type:0) like your example scripts
  return { gasPrice, type: 0 as const };
}

async function callWithRetry<T>(fn: () => Promise<T>, label?: string, attempts = 5, delayMs = 5000): Promise<T> {
  let lastErr: any;
  for (let i = 1; i <= attempts; i++) {
    try {
      if (label) console.log(`[${label}] attempt ${i}/${attempts}`);
      return await fn();
    } catch (err: any) {
      lastErr = err;
      console.log(
        `[${label}] failed attempt ${i}/${attempts}:`,
        err?.error?.message || err?.reason || err?.message || err
      );
      if (i < attempts) await sleep(delayMs);
    }
  }
  throw lastErr;
}

async function sendTxWithRetry(
  txFn: () => Promise<any>,
  label: string,
  attempts = 10,
  delayMs = 5000,
  confirmations = 1
) {
  let lastErr: any;
  for (let i = 1; i <= attempts; i++) {
    try {
      process.stdout.write(`[${label}] sending tx (attempt ${i}/${attempts})...\r`);
      const tx = await txFn();
      process.stdout.write(`[${label}] sending tx (attempt ${i}/${attempts})... ${tx.hash}\n`);
      const receipt = await tx.wait(confirmations);
      console.log(`[${label}] success: ${receipt.hash ?? receipt.transactionHash ?? tx.hash}`);
      return receipt;
    } catch (err: any) {
      lastErr = err;
      const hash = err?.transaction?.hash || err?.receipt?.transactionHash;
      console.log(
        `[${label}] failed tx attempt ${i}/${attempts}${hash ? ` (hash ${hash})` : ""}:`,
        err?.error?.message || err?.reason || err?.message || err
      );
      if (i < attempts) await sleep(delayMs);
    }
  }
  throw lastErr;
}

// ----- main deployment script -----
const func: any = async function (hre: any) {
  const {
    deployments: { deploy, getOrNull },
    network,
  } = hre;

  // ✅ hardhat-deploy/rocketh runtime: ethers is on hre
  const ethers = hre.ethers;
  if (!ethers) throw new Error("hre.ethers is undefined. Ensure @nomicfoundation/hardhat-ethers is installed/enabled.");

  console.log("Deploy ServiceBookingNFT + ServiceMarketplace (full-deployment)");

  const [deployer] = await ethers.getSigners();
  const bal = await ethers.provider.getBalance(deployer.address);

  const waitConfirmations = Number(envStr("WAIT_CONFIRMATIONS", "1"));
  const feeOv = await legacyFeeOverrides(ethers);

  console.log("Deployer:", deployer.address);
  console.log("Deployer balance:", bal.toString());
  console.log("Using gasPrice(gwei):", ethers.formatUnits(feeOv.gasPrice, "gwei"));
  console.log("waitConfirmations:", waitConfirmations);
  console.log("Network:", network.name);

  // ------------------------------------------------------------
  // Configuration (env-first; sane defaults)
  // ------------------------------------------------------------
  // IMPORTANT:
  // We deploy with deployer as initial defaultAdmin so this script can wire MINTER_ROLE.
  // If you want a different final admin, set RENTX_FINAL_ADMIN and the script will grant ops roles
  // and optionally begin default-admin transfer (2-step).
  const finalAdmin =
    getEnvAddress(ethers, "RENTX_FINAL_ADMIN", "SERVICE_FINAL_ADMIN", "FINAL_ADMIN") ?? deployer.address;

  const adminDelayStr = envStr("RENTX_ADMIN_DELAY", "0"); // uint48 in seconds
  const nftName = envStr("RENTX_NFT_NAME", "Service Booking NFT");
  const nftSymbol = envStr("RENTX_NFT_SYMBOL", "SBK");
  const baseUri = envStr("RENTX_BASE_URI", "ipfs://base/");

  const quoteSigner =
    getEnvAddress(ethers, "RENTX_QUOTE_SIGNER", "QUOTE_SIGNER") ?? deployer.address;

  const feeRecipient =
    getEnvAddress(ethers, "RENTX_FEE_RECIPIENT", "FEE_RECIPIENT") ?? deployer.address;

  const protocolFeeBpsStr = envStr("RENTX_PROTOCOL_FEE_BPS", "200");

  const permit2 = envStr("RENTX_PERMIT2", "0x000000000022D473030F116dDEE9F6B43aC78BA3");

  console.log("Configured finalAdmin:", finalAdmin);
  console.log("Configured quoteSigner:", quoteSigner);
  console.log("Configured feeRecipient:", feeRecipient);
  console.log("Configured protocolFeeBps:", protocolFeeBpsStr);
  console.log("Configured permit2:", permit2);

  if (!ethers.isAddress(finalAdmin)) throw new Error(`finalAdmin invalid: ${finalAdmin}`);
  if (!ethers.isAddress(quoteSigner)) throw new Error(`quoteSigner invalid: ${quoteSigner}`);
  if (!ethers.isAddress(feeRecipient)) throw new Error(`feeRecipient invalid: ${feeRecipient}`);
  if (!ethers.isAddress(permit2)) throw new Error(`permit2 invalid: ${permit2}`);

  // ------------------------------------------------------------
  // Deploy / Attach ServiceBookingNFT
  // ------------------------------------------------------------
  const existingNft = await getOrNull("ServiceBookingNFT");
  const bookingNFTDep = existingNft?.address
    ? existingNft
    : await deploy("ServiceBookingNFT", {
        from: deployer.address,
        log: true,
        // constructor(address defaultAdmin, uint48 adminDelay, string name, string symbol, string baseURI)
        args: [deployer.address, adminDelayStr, nftName, nftSymbol, baseUri],
        gasPrice: feeOv.gasPrice,
        // You can also set a hard gasLimit if you want, e.g.:
        // gasLimit: 3_500_000,
        waitConfirmations,
      });

  const bookingNFTAddress = bookingNFTDep.address;
  console.log("ServiceBookingNFT address:", bookingNFTAddress);

  const bookingNFT = await ethers.getContractAt("ServiceBookingNFT", bookingNFTAddress, deployer);

  // ------------------------------------------------------------
  // Deploy / Attach ServiceMarketplace
  // ------------------------------------------------------------
  const existingMkt = await getOrNull("ServiceMarketplace");
  const marketplaceDep = existingMkt?.address
    ? existingMkt
    : await deploy("ServiceMarketplace", {
        from: deployer.address,
        log: true,
        // constructor(address defaultAdmin, uint48 adminDelay, ServiceBookingNFT bookingNFT, address quoteSigner, address feeRecipient, uint96 protocolFeeBps, address permit2)
        args: [
          deployer.address,
          adminDelayStr,
          bookingNFTAddress,
          quoteSigner,
          feeRecipient,
          protocolFeeBpsStr,
          permit2,
        ],
        gasPrice: feeOv.gasPrice,
        waitConfirmations,
      });

  const marketplaceAddress = marketplaceDep.address;
  console.log("ServiceMarketplace address:", marketplaceAddress);

  const marketplace = await ethers.getContractAt("ServiceMarketplace", marketplaceAddress, deployer);

  // ------------------------------------------------------------
  // Wire: grant ServiceBookingNFT.MINTER_ROLE to marketplace
  // ------------------------------------------------------------
  const MINTER_ROLE = await callWithRetry(() => bookingNFT.MINTER_ROLE(), "ServiceBookingNFT.MINTER_ROLE()");
  const hasMinter = await callWithRetry(
    () => bookingNFT.hasRole(MINTER_ROLE, marketplaceAddress),
    "ServiceBookingNFT.hasRole(MINTER_ROLE, marketplace)"
  );

  if (!hasMinter) {
    await sendTxWithRetry(
      () => bookingNFT.grantRole(MINTER_ROLE, marketplaceAddress, { ...feeOv }),
      `ServiceBookingNFT.grantRole(MINTER_ROLE, ${marketplaceAddress})`,
      10,
      5000,
      waitConfirmations
    );
  } else {
    console.log("MINTER_ROLE already granted to marketplace.");
  }

  // ------------------------------------------------------------
  // Optional: grant ops roles to finalAdmin (so they can operate immediately)
  // ------------------------------------------------------------
  if (finalAdmin.toLowerCase() !== deployer.address.toLowerCase()) {
    const MANAGER_ROLE = await callWithRetry(() => bookingNFT.MANAGER_ROLE(), "ServiceBookingNFT.MANAGER_ROLE()");
    const PAUSER_ROLE_NFT = await callWithRetry(() => bookingNFT.PAUSER_ROLE(), "ServiceBookingNFT.PAUSER_ROLE()");

    const OPERATOR_ROLE = await callWithRetry(() => marketplace.OPERATOR_ROLE(), "ServiceMarketplace.OPERATOR_ROLE()");
    const PAUSER_ROLE_MKT = await callWithRetry(() => marketplace.PAUSER_ROLE(), "ServiceMarketplace.PAUSER_ROLE()");

    // NFT roles
    if (!(await bookingNFT.hasRole(MANAGER_ROLE, finalAdmin))) {
      await sendTxWithRetry(
        () => bookingNFT.grantRole(MANAGER_ROLE, finalAdmin, { ...feeOv }),
        `ServiceBookingNFT.grantRole(MANAGER_ROLE, ${finalAdmin})`,
        10,
        5000,
        waitConfirmations
      );
    }
    if (!(await bookingNFT.hasRole(PAUSER_ROLE_NFT, finalAdmin))) {
      await sendTxWithRetry(
        () => bookingNFT.grantRole(PAUSER_ROLE_NFT, finalAdmin, { ...feeOv }),
        `ServiceBookingNFT.grantRole(PAUSER_ROLE, ${finalAdmin})`,
        10,
        5000,
        waitConfirmations
      );
    }

    // Marketplace roles
    if (!(await marketplace.hasRole(OPERATOR_ROLE, finalAdmin))) {
      await sendTxWithRetry(
        () => marketplace.grantRole(OPERATOR_ROLE, finalAdmin, { ...feeOv }),
        `ServiceMarketplace.grantRole(OPERATOR_ROLE, ${finalAdmin})`,
        10,
        5000,
        waitConfirmations
      );
    }
    if (!(await marketplace.hasRole(PAUSER_ROLE_MKT, finalAdmin))) {
      await sendTxWithRetry(
        () => marketplace.grantRole(PAUSER_ROLE_MKT, finalAdmin, { ...feeOv }),
        `ServiceMarketplace.grantRole(PAUSER_ROLE, ${finalAdmin})`,
        10,
        5000,
        waitConfirmations
      );
    }

    // Optional: begin default-admin transfer (2-step). New admin must later accept.
    const doBeginTransfer = ["1", "true", "yes"].includes(envStr("RENTX_BEGIN_ADMIN_TRANSFER", "0").toLowerCase());
    if (doBeginTransfer) {
      console.log("Beginning DEFAULT_ADMIN_ROLE transfer to finalAdmin (2-step)...");
      // AccessControlDefaultAdminRules exposes beginDefaultAdminTransfer/acceptDefaultAdminTransfer. :contentReference[oaicite:2]{index=2}
      await sendTxWithRetry(
        () => bookingNFT.beginDefaultAdminTransfer(finalAdmin, { ...feeOv }),
        `ServiceBookingNFT.beginDefaultAdminTransfer(${finalAdmin})`,
        10,
        5000,
        waitConfirmations
      );
      await sendTxWithRetry(
        () => marketplace.beginDefaultAdminTransfer(finalAdmin, { ...feeOv }),
        `ServiceMarketplace.beginDefaultAdminTransfer(${finalAdmin})`,
        10,
        5000,
        waitConfirmations
      );
      console.log(
        `NOTE: finalAdmin must call acceptDefaultAdminTransfer() on BOTH contracts after the delay (adminDelay=${adminDelayStr}s).`
      );
    }
  }

  console.log("Deployment complete.");
  console.log("ServiceBookingNFT:", bookingNFTAddress);
  console.log("ServiceMarketplace:", marketplaceAddress);
};

// same metadata pattern as your example
(func as any).skip = async () => false;
(func as any).tags = ["full-deployment", "service-marketplace", "erc721", "marketplace"];

export default func;
