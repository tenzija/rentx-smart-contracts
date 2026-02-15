import { task } from "hardhat/config";
import fs from "node:fs";
import path from "node:path";

function mustBeAddress(label: string, value: string) {
    // `ethers` lives on hre; we validate inside the action where ethers exists.
    if (!value || typeof value !== "string")
        throw new Error(`${label} missing`);
}

task("deploy", "Deploy ServiceBookingNFT + ServiceMarketplace")
    .addOptionalParam("admin", "Default admin address (defaults to deployer)")
    .addOptionalParam(
        "adminDelay",
        "AccessControlDefaultAdminRules delay in seconds (uint48)",
        "0",
    )
    .addOptionalParam("nftName", "NFT name", "Service Booking NFT")
    .addOptionalParam("nftSymbol", "NFT symbol", "SBK")
    .addOptionalParam("baseUri", "Base token URI", "ipfs://base/")
    .addOptionalParam(
        "quoteSigner",
        "EIP-712 quote signer address (defaults to deployer)",
    )
    .addOptionalParam(
        "feeRecipient",
        "Protocol fee recipient (defaults to deployer)",
    )
    .addOptionalParam("protocolFeeBps", "Protocol fee in bps (uint96)", "200")
    .addOptionalParam(
        "permit2",
        "Permit2 address (set to 0x000...0 to disable)",
        // Permit2 is deployed on Sepolia at this address (verified on Sepolia Etherscan). :contentReference[oaicite:0]{index=0}
        "0x000000000022D473030F116dDEE9F6B43aC78BA3",
    )
    .setAction(async (args, hre) => {
        const { ethers } = await hre.network.connect();

        const [deployer] = await ethers.getSigners();
        const network = await ethers.provider.getNetwork();

        const admin = (args.admin as string | undefined) ?? deployer.address;
        const adminDelay = BigInt(args.adminDelay as string);
        const nftName = args.nftName as string;
        const nftSymbol = args.nftSymbol as string;
        const baseUri = args.baseUri as string;

        const quoteSigner =
            (args.quoteSigner as string | undefined) ?? deployer.address;
        const feeRecipient =
            (args.feeRecipient as string | undefined) ?? deployer.address;
        const protocolFeeBps = BigInt(args.protocolFeeBps as string);
        const permit2 = args.permit2 as string;

        // Basic validation
        if (!ethers.isAddress(admin))
            throw new Error(`admin is not a valid address: ${admin}`);
        if (!ethers.isAddress(quoteSigner))
            throw new Error(
                `quoteSigner is not a valid address: ${quoteSigner}`,
            );
        if (!ethers.isAddress(feeRecipient))
            throw new Error(
                `feeRecipient is not a valid address: ${feeRecipient}`,
            );
        if (!ethers.isAddress(permit2))
            throw new Error(`permit2 is not a valid address: ${permit2}`);

        console.log(
            `\nNetwork: ${hre.network.name} (chainId=${network.chainId})`,
        );
        console.log(`Deployer: ${deployer.address}`);

        // 1) Deploy ServiceBookingNFT
        console.log("\nDeploying ServiceBookingNFT...");
        const bookingNFT = await ethers.deployContract("ServiceBookingNFT", [
            admin,
            adminDelay,
            nftName,
            nftSymbol,
            baseUri,
        ]);
        await bookingNFT.waitForDeployment();
        const bookingNFTAddress = await bookingNFT.getAddress();
        console.log(`ServiceBookingNFT deployed: ${bookingNFTAddress}`);

        // 2) Deploy ServiceMarketplace
        console.log("\nDeploying ServiceMarketplace...");
        const marketplace = await ethers.deployContract("ServiceMarketplace", [
            admin,
            adminDelay,
            bookingNFTAddress,
            quoteSigner,
            feeRecipient,
            protocolFeeBps,
            permit2,
        ]);
        await marketplace.waitForDeployment();
        const marketplaceAddress = await marketplace.getAddress();
        console.log(`ServiceMarketplace deployed: ${marketplaceAddress}`);

        // 3) Grant MINTER_ROLE to marketplace
        console.log("\nGranting MINTER_ROLE to marketplace...");
        const MINTER_ROLE = await bookingNFT.MINTER_ROLE();
        const grantTx = await bookingNFT
            .connect(deployer)
            .grantRole(MINTER_ROLE, marketplaceAddress);
        const grantRcpt = await grantTx.wait();
        console.log(`MINTER_ROLE granted in tx: ${grantRcpt?.hash}`);

        // 4) Save deployment info
        const outDir = path.join(process.cwd(), "deployments");
        fs.mkdirSync(outDir, { recursive: true });

        const outFile = path.join(outDir, `${hre.network.name}.json`);
        const payload = {
            network: hre.network.name,
            chainId: network.chainId.toString(),
            deployer: deployer.address,
            timestamp: new Date().toISOString(),
            contracts: {
                ServiceBookingNFT: {
                    address: bookingNFTAddress,
                    constructorArgs: {
                        defaultAdmin: admin,
                        adminDelay: adminDelay.toString(),
                        name: nftName,
                        symbol: nftSymbol,
                        baseURI: baseUri,
                    },
                },
                ServiceMarketplace: {
                    address: marketplaceAddress,
                    constructorArgs: {
                        defaultAdmin: admin,
                        adminDelay: adminDelay.toString(),
                        bookingNFT: bookingNFTAddress,
                        quoteSigner,
                        feeRecipient,
                        protocolFeeBps: protocolFeeBps.toString(),
                        permit2,
                    },
                },
            },
        };

        fs.writeFileSync(outFile, JSON.stringify(payload, null, 2), "utf-8");
        console.log(`\nSaved deployment to: ${outFile}\n`);
    });
