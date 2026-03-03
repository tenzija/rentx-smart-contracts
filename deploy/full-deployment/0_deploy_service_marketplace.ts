//// npx hardhat deploy --network sepolia --tags full-deployment
import { Interface, isAddress } from "ethers";
import { artifacts, deployScript } from "../../rocketh/deploy.js";

const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms));
const EIP1967_IMPLEMENTATION_SLOT =
  "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";

function envStr(key: string, fallback: string) {
  const v = process.env[key];
  return v === undefined || v === null || v === "" ? fallback : v;
}

function envBool(key: string, fallback = false) {
  const v = process.env[key];
  if (v === undefined || v === null || v === "") return fallback;
  return ["1", "true", "yes"].includes(v.toLowerCase());
}

function getEnvAddress(...keys: string[]) {
  for (const k of keys) {
    const v = process.env[k];
    if (v && isAddress(v)) return v;
  }
  return null;
}

async function callWithRetry<T>(
  fn: () => Promise<T>,
  label?: string,
  attempts = 5,
  delayMs = 5000
): Promise<T> {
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

function encodeInitData(abi: any, functionName: string, args: unknown[]) {
  return new Interface(abi).encodeFunctionData(functionName, args);
}

async function getProxyImplementationAddress(env: any, proxyAddress: string) {
  const raw = (await env.network.provider.request({
    method: "eth_getStorageAt",
    params: [proxyAddress, EIP1967_IMPLEMENTATION_SLOT, "latest"],
  })) as string;

  if (!raw || raw === "0x" || /^0x0+$/.test(raw)) return null;

  const candidate = `0x${raw.slice(-40)}`;
  if (!isAddress(candidate)) return null;

  return candidate;
}

export default deployScript(
  async (env: any) => {
    const { namedAccounts } = env;
    const { deployer } = namedAccounts;

    // rocketh/hardhat-deploy v2 style helpers
    const getOrNull =
      typeof env.getOrNull === "function"
        ? env.getOrNull.bind(env)
        : async (name: string) => {
            try {
              return await env.get(name);
            } catch {
              return null;
            }
          };

    const waitConfirmations = Number(envStr("WAIT_CONFIRMATIONS", "1"));
    const doUpgrade = envBool("RCX_DO_UPGRADE", false);
    const forceLegacyProxyRedeploy = envBool("RCX_REDEPLOY_LEGACY_AS_PROXY", false);
    const proxyArtifact = (artifacts as any).OpenZeppelinERC1967Proxy;

    if (!proxyArtifact) {
      throw new Error(
        "OpenZeppelinERC1967Proxy artifact missing. Run `npx hardhat compile` first."
      );
    }

    console.log("Deploy ServiceBookingNFT + ServiceMarketplace (full-deployment)");
    console.log("Deployer:", deployer);
    console.log("waitConfirmations:", waitConfirmations);
    console.log("Network:", env.network?.name ?? "unknown");
    console.log("RCX_DO_UPGRADE:", doUpgrade);
    console.log("RCX_REDEPLOY_LEGACY_AS_PROXY:", forceLegacyProxyRedeploy);

    // ------------------------------------------------------------
    // Configuration (env-first; sane defaults)
    // ------------------------------------------------------------
    const finalAdmin =
      getEnvAddress("RCX_FINAL_ADMIN", "SERVICE_FINAL_ADMIN", "FINAL_ADMIN") ?? deployer;

    const adminDelayStr = envStr("RCX_ADMIN_DELAY", "0");
    const adminDelay = BigInt(adminDelayStr);

    const nftName = envStr("RCX_NFT_NAME", "Service Booking NFT");
    const nftSymbol = envStr("RCX_NFT_SYMBOL", "SBK");
    const baseUri = envStr("RCX_BASE_URI", "ipfs://base/");

    const quoteSigner = getEnvAddress("RCX_QUOTE_SIGNER", "QUOTE_SIGNER") ?? deployer;
    const feeRecipient = getEnvAddress("RCX_FEE_RECIPIENT", "FEE_RECIPIENT") ?? deployer;

    const protocolFeeBpsStr = envStr("RCX_PROTOCOL_FEE_BPS", "200");
    const protocolFeeBps = BigInt(protocolFeeBpsStr);

    // Permit2 is indeed deployed on Sepolia at this address.
    // (Verified contract on Sepolia Etherscan.)
    const permit2 = envStr("RCX_PERMIT2", "0x000000000022D473030F116dDEE9F6B43aC78BA3");

    console.log("Configured finalAdmin:", finalAdmin);
    console.log("Configured quoteSigner:", quoteSigner);
    console.log("Configured feeRecipient:", feeRecipient);
    console.log("Configured protocolFeeBps:", protocolFeeBpsStr);
    console.log("Configured permit2:", permit2);

    if (!isAddress(finalAdmin)) throw new Error(`finalAdmin invalid: ${finalAdmin}`);
    if (!isAddress(quoteSigner)) throw new Error(`quoteSigner invalid: ${quoteSigner}`);
    if (!isAddress(feeRecipient)) throw new Error(`feeRecipient invalid: ${feeRecipient}`);
    if (!isAddress(permit2)) throw new Error(`permit2 invalid: ${permit2}`);

    // ------------------------------------------------------------
    // Deploy implementation + proxy (ServiceBookingNFT)
    // ------------------------------------------------------------
    const bookingNFTImpl = await env.deploy("ServiceBookingNFT_Implementation", {
      account: deployer,
      artifact: artifacts.ServiceBookingNFT,
      args: [],
      confirmations: waitConfirmations,
    });
    console.log("ServiceBookingNFT impl:", bookingNFTImpl.address);

    const existingNftProxy = await getOrNull("ServiceBookingNFT");
    const existingNftImpl = existingNftProxy?.address
      ? await getProxyImplementationAddress(env, existingNftProxy.address)
      : null;

    let bookingNFT = existingNftProxy;
    let redeployNftProxy = false;

    if (existingNftProxy?.address && !existingNftImpl) {
      if (!forceLegacyProxyRedeploy) {
        throw new Error(
          `Existing deployment ServiceBookingNFT at ${existingNftProxy.address} is not an ERC1967 proxy. ` +
            "Set RCX_REDEPLOY_LEGACY_AS_PROXY=1 to overwrite deployment metadata with a new proxy."
        );
      }
      redeployNftProxy = true;
    }

    if (!bookingNFT?.address || redeployNftProxy) {
      const initData = encodeInitData(artifacts.ServiceBookingNFT.abi, "initialize", [
        deployer,
        adminDelay,
        nftName,
        nftSymbol,
        baseUri,
      ]);

      bookingNFT = await env.deploy("ServiceBookingNFT", {
        account: deployer,
        artifact: proxyArtifact,
        args: [bookingNFTImpl.address, initData],
        confirmations: waitConfirmations,
        ...(redeployNftProxy ? { alwaysOverride: true } : {}),
      });
      console.log("ServiceBookingNFT proxy deployed:", bookingNFT.address);
    } else {
      console.log("ServiceBookingNFT proxy address:", bookingNFT.address);
    }

    const currentNftImpl = await getProxyImplementationAddress(env, bookingNFT.address);
    if (currentNftImpl && currentNftImpl.toLowerCase() !== bookingNFTImpl.address.toLowerCase()) {
      if (doUpgrade) {
        console.log(
          `Upgrading ServiceBookingNFT proxy from ${currentNftImpl} to ${bookingNFTImpl.address}...`
        );
        await env.execute(bookingNFT, {
          functionName: "upgradeToAndCall",
          args: [bookingNFTImpl.address, "0x"],
          account: deployer,
          confirmations: waitConfirmations,
        });
      } else {
        console.log(
          `ServiceBookingNFT has newer implementation available (${bookingNFTImpl.address}) but RCX_DO_UPGRADE is disabled.`
        );
      }
    } else if (currentNftImpl) {
      console.log("ServiceBookingNFT proxy already points to latest implementation.");
    }

    console.log("ServiceBookingNFT address:", bookingNFT.address);

    // ------------------------------------------------------------
    // Deploy implementation + proxy (ServiceMarketplace)
    // ------------------------------------------------------------
    const marketplaceImpl = await env.deploy("ServiceMarketplace_Implementation", {
      account: deployer,
      artifact: artifacts.ServiceMarketplace,
      args: [],
      confirmations: waitConfirmations,
    });
    console.log("ServiceMarketplace impl:", marketplaceImpl.address);

    const existingMktProxy = await getOrNull("ServiceMarketplace");
    const existingMktImpl = existingMktProxy?.address
      ? await getProxyImplementationAddress(env, existingMktProxy.address)
      : null;

    let marketplace = existingMktProxy;
    let redeployMktProxy = false;

    if (existingMktProxy?.address && !existingMktImpl) {
      if (!forceLegacyProxyRedeploy) {
        throw new Error(
          `Existing deployment ServiceMarketplace at ${existingMktProxy.address} is not an ERC1967 proxy. ` +
            "Set RCX_REDEPLOY_LEGACY_AS_PROXY=1 to overwrite deployment metadata with a new proxy."
        );
      }
      redeployMktProxy = true;
    }

    if (!marketplace?.address || redeployMktProxy) {
      const initData = encodeInitData(artifacts.ServiceMarketplace.abi, "initialize", [
        deployer,
        adminDelay,
        bookingNFT.address,
        quoteSigner,
        feeRecipient,
        protocolFeeBps,
        permit2,
      ]);

      marketplace = await env.deploy("ServiceMarketplace", {
        account: deployer,
        artifact: proxyArtifact,
        args: [marketplaceImpl.address, initData],
        confirmations: waitConfirmations,
        ...(redeployMktProxy ? { alwaysOverride: true } : {}),
      });
      console.log("ServiceMarketplace proxy deployed:", marketplace.address);
    } else {
      console.log("ServiceMarketplace proxy address:", marketplace.address);
    }

    const currentMktImpl = await getProxyImplementationAddress(env, marketplace.address);
    if (currentMktImpl && currentMktImpl.toLowerCase() !== marketplaceImpl.address.toLowerCase()) {
      if (doUpgrade) {
        console.log(
          `Upgrading ServiceMarketplace proxy from ${currentMktImpl} to ${marketplaceImpl.address}...`
        );
        await env.execute(marketplace, {
          functionName: "upgradeToAndCall",
          args: [marketplaceImpl.address, "0x"],
          account: deployer,
          confirmations: waitConfirmations,
        });
      } else {
        console.log(
          `ServiceMarketplace has newer implementation available (${marketplaceImpl.address}) but RCX_DO_UPGRADE is disabled.`
        );
      }
    } else if (currentMktImpl) {
      console.log("ServiceMarketplace proxy already points to latest implementation.");
    }

    console.log("ServiceMarketplace address:", marketplace.address);

    // ------------------------------------------------------------
    // Wire: grant ServiceBookingNFT.MINTER_ROLE to marketplace
    // ------------------------------------------------------------
    const MINTER_ROLE = await callWithRetry(
      () =>
        env.read(bookingNFT, {
          functionName: "MINTER_ROLE",
          args: [],
        }),
      "ServiceBookingNFT.MINTER_ROLE()"
    );

    const hasMinter = await callWithRetry(
      () =>
        env.read(bookingNFT, {
          functionName: "hasRole",
          args: [MINTER_ROLE, marketplace.address],
        }),
      "ServiceBookingNFT.hasRole(MINTER_ROLE, marketplace)"
    );

    if (!hasMinter) {
      console.log("Granting MINTER_ROLE to marketplace...");
      await env.execute(bookingNFT, {
        functionName: "grantRole",
        args: [MINTER_ROLE, marketplace.address],
        account: deployer,
        confirmations: waitConfirmations,
      });
    } else {
      console.log("MINTER_ROLE already granted to marketplace.");
    }

    // ------------------------------------------------------------
    // Optional: grant ops roles + begin admin transfer
    // ------------------------------------------------------------
    if (finalAdmin.toLowerCase() !== deployer.toLowerCase()) {
      const MANAGER_ROLE = await env.read(bookingNFT, { functionName: "MANAGER_ROLE", args: [] });
      const PAUSER_ROLE_NFT = await env.read(bookingNFT, { functionName: "PAUSER_ROLE", args: [] });

      const OPERATOR_ROLE = await env.read(marketplace, { functionName: "OPERATOR_ROLE", args: [] });
      const PAUSER_ROLE_MKT = await env.read(marketplace, { functionName: "PAUSER_ROLE", args: [] });

      const ensureRole = async (dep: any, role: any, who: string, label: string) => {
        const already = await env.read(dep, { functionName: "hasRole", args: [role, who] });
        if (!already) {
          console.log(`Granting ${label} to ${who}...`);
          await env.execute(dep, {
            functionName: "grantRole",
            args: [role, who],
            account: deployer,
            confirmations: waitConfirmations,
          });
        }
      };

      await ensureRole(bookingNFT, MANAGER_ROLE, finalAdmin, "MANAGER_ROLE");
      await ensureRole(bookingNFT, PAUSER_ROLE_NFT, finalAdmin, "PAUSER_ROLE (NFT)");
      await ensureRole(marketplace, OPERATOR_ROLE, finalAdmin, "OPERATOR_ROLE");
      await ensureRole(marketplace, PAUSER_ROLE_MKT, finalAdmin, "PAUSER_ROLE (MKT)");

      const doBeginTransfer = ["1", "true", "yes"].includes(
        envStr("RCX_BEGIN_ADMIN_TRANSFER", "0").toLowerCase()
      );

      if (doBeginTransfer) {
        console.log("Beginning DEFAULT_ADMIN_ROLE transfer to finalAdmin (2-step)...");

        await env.execute(bookingNFT, {
          functionName: "beginDefaultAdminTransfer",
          args: [finalAdmin],
          account: deployer,
          confirmations: waitConfirmations,
        });

        await env.execute(marketplace, {
          functionName: "beginDefaultAdminTransfer",
          args: [finalAdmin],
          account: deployer,
          confirmations: waitConfirmations,
        });

        console.log(
          `NOTE: finalAdmin must call acceptDefaultAdminTransfer() on BOTH contracts after the delay (adminDelay=${adminDelayStr}s).`
        );
      }
    }

    console.log("Deployment complete.");
    console.log("ServiceBookingNFT:", bookingNFT.address);
    console.log("ServiceMarketplace:", marketplace.address);
  },
  {
    tags: ["full-deployment", "service-marketplace", "erc721", "marketplace"],
  }
);
