import { expect } from "chai";
import hre from "hardhat";
import type { TypedDataDomain, TypedDataField } from "ethers";

const { ethers, networkHelpers } = await hre.network.connect();

function lower(a: string) {
  return a.toLowerCase();
}

type LineItem = {
  serviceType: bigint;
  start: bigint;
  end: bigint;
  units: bigint;
  provider: string;
  price: bigint;
  offchainRef: string; // bytes32 hex
  metadataHash: string; // bytes32 hex
  transferable: boolean;
};

type Quote = {
  payer: string;
  recipient: string;
  paymentToken: string;
  totalAmount: bigint;
  nonce: bigint;
  expiresAt: bigint;
};

const LINE_ITEM_TYPE =
  "LineItem(uint8 serviceType,uint64 start,uint64 end,uint32 units,address provider,uint256 price,bytes32 offchainRef,bytes32 metadataHash,bool transferable)";
const QUOTE_TYPE =
  "Quote(address payer,address recipient,address paymentToken,uint256 totalAmount,uint256 nonce,uint64 expiresAt,bytes32 itemsHash)";

const LINE_ITEM_TYPEHASH = ethers.keccak256(ethers.toUtf8Bytes(LINE_ITEM_TYPE));

const abi = ethers.AbiCoder.defaultAbiCoder();

function hashLineItem(item: LineItem): string {
  return ethers.keccak256(
    abi.encode(
      [
        "bytes32",
        "uint8",
        "uint64",
        "uint64",
        "uint32",
        "address",
        "uint256",
        "bytes32",
        "bytes32",
        "bool",
      ],
      [
        LINE_ITEM_TYPEHASH,
        item.serviceType,
        item.start,
        item.end,
        item.units,
        item.provider,
        item.price,
        item.offchainRef,
        item.metadataHash,
        item.transferable,
      ],
    ),
  );
}

function hashItems(items: LineItem[]): string {
  const hashes = items.map(hashLineItem);
  return ethers.keccak256(ethers.concat(hashes));
}

async function signQuote(params: {
  marketplaceAddress: string;
  chainId: bigint;
  quoteSigner: any;
  q: Quote;
  items: LineItem[];
}) {
  const itemsHash = hashItems(params.items);

  const domain: TypedDataDomain = {
    name: "ServiceMarketplace",
    version: "1",
    chainId: params.chainId,
    verifyingContract: params.marketplaceAddress,
  };

  const types: Record<string, TypedDataField[]> = {
    Quote: [
      { name: "payer", type: "address" },
      { name: "recipient", type: "address" },
      { name: "paymentToken", type: "address" },
      { name: "totalAmount", type: "uint256" },
      { name: "nonce", type: "uint256" },
      { name: "expiresAt", type: "uint64" },
      { name: "itemsHash", type: "bytes32" },
    ],
  };

  const message = { ...params.q, itemsHash };

  const digest = ethers.TypedDataEncoder.hash(domain, types, message);
  const signature = await params.quoteSigner.signTypedData(
    domain,
    types,
    message,
  );

  return { itemsHash, digest, signature };
}

async function deployUupsProxy(contractName: string, initArgs: any[]): Promise<{
  implementation: any;
  proxy: any;
  instance: any;
}> {
  const implementation = await ethers.deployContract(contractName);
  const initData = implementation.interface.encodeFunctionData(
    "initialize",
    initArgs,
  );
  const proxy = await ethers.deployContract("OpenZeppelinERC1967Proxy", [
    await implementation.getAddress(),
    initData,
  ]);
  const instance = await ethers.getContractAt(
    contractName as any,
    await proxy.getAddress(),
  );

  return { implementation, proxy, instance };
}

describe("ServiceMarketplace", function () {
  async function deployFixture() {
    const [
      admin,
      payer,
      relayer,
      quoteSigner,
      feeRecipient,
      provider1,
      provider2,
    ] = await ethers.getSigners();
    const chainId = (await ethers.provider.getNetwork()).chainId;

    const { implementation: bookingNFTImpl, instance: bookingNFT } =
      await deployUupsProxy("ServiceBookingNFT", [
        admin.address,
        0,
        "Service Booking NFT",
        "SBK",
        "ipfs://base/",
      ]);

    const permit2 = await ethers.deployContract("MockPermit2", []);
    const erc20 = await ethers.deployContract("MockERC20", [
      "Mock USD",
      "mUSD",
    ]);
    const feeToken = await ethers.deployContract("FeeOnTransferERC20", [
      "Fee Token",
      "FEE",
    ]);

    const protocolFeeBps = 200n;

    const { implementation: marketplaceImpl, instance: marketplace } =
      await deployUupsProxy("ServiceMarketplace", [
        admin.address,
        0,
        await bookingNFT.getAddress(),
        quoteSigner.address,
        feeRecipient.address,
        protocolFeeBps,
        await permit2.getAddress(),
      ]);

    // Grant MINTER_ROLE to marketplace
    const MINTER_ROLE = await bookingNFT.MINTER_ROLE();
    await bookingNFT
      .connect(admin)
      .grantRole(MINTER_ROLE, await marketplace.getAddress());

    return {
      chainId,
      admin,
      payer,
      relayer,
      quoteSigner,
      feeRecipient,
      provider1,
      provider2,
      bookingNFT,
      bookingNFTImpl,
      marketplace,
      marketplaceImpl,
      permit2,
      erc20,
      feeToken,
      protocolFeeBps,
      MINTER_ROLE,
    };
  }

  function makeItems(now: bigint, provider1: string, provider2: string) {
    const i1: LineItem = {
      serviceType: 1n, // RENT_DAILY
      start: now + 100n,
      end: now + 200n,
      units: 1n,
      provider: provider1,
      price: 1_000n,
      offchainRef: ethers.keccak256(ethers.toUtf8Bytes("offchain-1")),
      metadataHash: ethers.keccak256(ethers.toUtf8Bytes("meta-1")),
      transferable: true,
    };

    const i2: LineItem = {
      serviceType: 3n, // FLIGHT
      start: 0n,
      end: 0n,
      units: 2n,
      provider: provider2,
      price: 2_000n,
      offchainRef: ethers.keccak256(ethers.toUtf8Bytes("offchain-2")),
      metadataHash: ethers.keccak256(ethers.toUtf8Bytes("meta-2")),
      transferable: false,
    };

    return [i1, i2] as const;
  }

  it("admin setters: only OPERATOR_ROLE, validate inputs, emit events", async function () {
    const { marketplace, admin, payer } =
      await networkHelpers.loadFixture(deployFixture);

    const OPERATOR_ROLE = await marketplace.OPERATOR_ROLE();

    await expect(marketplace.connect(payer).setFeeRecipient(payer.address))
      .to.be.revertedWithCustomError(
        marketplace,
        "AccessControlUnauthorizedAccount",
      )
      .withArgs(payer.address, OPERATOR_ROLE);

    await expect(
      marketplace.connect(admin).setQuoteSigner(ethers.ZeroAddress),
    ).to.be.revertedWith("signer=0");
    await expect(
      marketplace.connect(admin).setFeeRecipient(ethers.ZeroAddress),
    ).to.be.revertedWith("recipient=0");
    await expect(
      marketplace.connect(admin).setProtocolFeeBps(10_001),
    ).to.be.revertedWith("fee too high");

    await expect(marketplace.connect(admin).setPermit2(ethers.ZeroAddress))
      .to.emit(marketplace, "Permit2Updated")
      .withArgs(ethers.ZeroAddress);

    expect(lower(await marketplace.permit2())).to.equal(
      lower(ethers.ZeroAddress),
    );
  });

  it("UUPS: initializer cannot be called twice", async function () {
    const {
      marketplace,
      admin,
      bookingNFT,
      quoteSigner,
      feeRecipient,
      protocolFeeBps,
      permit2,
    } = await networkHelpers.loadFixture(deployFixture);

    await expect(
      marketplace.initialize(
        admin.address,
        0,
        await bookingNFT.getAddress(),
        quoteSigner.address,
        feeRecipient.address,
        protocolFeeBps,
        await permit2.getAddress(),
      ),
    ).to.be.revertedWithCustomError(marketplace, "InvalidInitialization");
  });

  it("UUPS: only DEFAULT_ADMIN_ROLE can upgrade and state is preserved", async function () {
    const {
      marketplace,
      admin,
      payer,
      quoteSigner,
      bookingNFT,
      protocolFeeBps,
      feeRecipient,
      chainId,
    } = await networkHelpers.loadFixture(deployFixture);

    const now = BigInt(await networkHelpers.time.latest());
    const q: Quote = {
      payer: payer.address,
      recipient: payer.address,
      paymentToken: ethers.ZeroAddress,
      totalAmount: 0n,
      nonce: 999n,
      expiresAt: now + 3600n,
    };

    const { signature } = await signQuote({
      marketplaceAddress: await marketplace.getAddress(),
      chainId,
      quoteSigner,
      q,
      items: [],
    });

    await marketplace.connect(payer).purchase(q, [], signature, { value: 0n });
    expect(await marketplace.nonceUsed(q.payer, q.nonce)).to.equal(true);

    const v2Impl = await ethers.deployContract("ServiceMarketplaceV2Mock");
    const DEFAULT_ADMIN_ROLE = await marketplace.DEFAULT_ADMIN_ROLE();

    await expect(
      marketplace
        .connect(payer)
        .upgradeToAndCall(await v2Impl.getAddress(), "0x"),
    )
      .to.be.revertedWithCustomError(
        marketplace,
        "AccessControlUnauthorizedAccount",
      )
      .withArgs(payer.address, DEFAULT_ADMIN_ROLE);

    await marketplace
      .connect(admin)
      .upgradeToAndCall(await v2Impl.getAddress(), "0x");

    const marketplaceV2 = await ethers.getContractAt(
      "ServiceMarketplaceV2Mock",
      await marketplace.getAddress(),
    );

    expect(await marketplaceV2.version()).to.equal(2n);
    expect(await marketplace.protocolFeeBps()).to.equal(protocolFeeBps);
    expect(lower(await marketplace.feeRecipient())).to.equal(
      lower(feeRecipient.address),
    );
    expect(lower(await marketplace.bookingNFT())).to.equal(
      lower(await bookingNFT.getAddress()),
    );
    expect(await marketplace.nonceUsed(q.payer, q.nonce)).to.equal(true);
  });

  it("pause/unpause blocks purchase (EnforcedPause)", async function () {
    const {
      marketplace,
      admin,
      payer,
      quoteSigner,
      provider1,
      provider2,
      chainId,
    } = await networkHelpers.loadFixture(deployFixture);

    await marketplace.connect(admin).pause();

    const now = BigInt(await networkHelpers.time.latest());
    const items = makeItems(now, provider1.address, provider2.address);
    const total = items[0].price + items[1].price;

    const q: Quote = {
      payer: payer.address,
      recipient: payer.address,
      paymentToken: ethers.ZeroAddress,
      totalAmount: total,
      nonce: 1n,
      expiresAt: now + 3600n,
    };

    const { signature } = await signQuote({
      marketplaceAddress: await marketplace.getAddress(),
      chainId,
      quoteSigner,
      q,
      items: [...items],
    });

    await expect(
      marketplace
        .connect(payer)
        .purchase(q, [...items], signature, { value: total }),
    ).to.be.revertedWithCustomError(marketplace, "EnforcedPause");
  });

  it("purchase (native): happy path mints NFTs, updates pending, emits Purchased, marks nonce used", async function () {
    const {
      marketplace,
      bookingNFT,
      chainId,
      payer,
      quoteSigner,
      feeRecipient,
      provider1,
      provider2,
      protocolFeeBps,
    } = await networkHelpers.loadFixture(deployFixture);

    const now = BigInt(await networkHelpers.time.latest());
    const items = makeItems(now, provider1.address, provider2.address);
    const total = items[0].price + items[1].price;

    const q: Quote = {
      payer: payer.address,
      recipient: payer.address,
      paymentToken: ethers.ZeroAddress,
      totalAmount: total,
      nonce: 7n,
      expiresAt: now + 3600n,
    };

    const { signature, digest } = await signQuote({
      marketplaceAddress: await marketplace.getAddress(),
      chainId,
      quoteSigner,
      q,
      items: [...items],
    });

    await expect(
      marketplace
        .connect(payer)
        .purchase(q, [...items], signature, { value: total }),
    )
      .to.emit(marketplace, "Purchased")
      .withArgs(digest, q.payer, q.recipient, q.paymentToken, q.totalAmount, 2);

    expect(await marketplace.nonceUsed(q.payer, q.nonce)).to.equal(true);

    const fee1 = (items[0].price * protocolFeeBps) / 10_000n;
    const fee2 = (items[1].price * protocolFeeBps) / 10_000n;

    const provider1Amount = items[0].price - fee1;
    const provider2Amount = items[1].price - fee2;

    expect(
      await marketplace.pending(feeRecipient.address, ethers.ZeroAddress),
    ).to.equal(fee1 + fee2);
    expect(
      await marketplace.pending(provider1.address, ethers.ZeroAddress),
    ).to.equal(provider1Amount);
    expect(
      await marketplace.pending(provider2.address, ethers.ZeroAddress),
    ).to.equal(provider2Amount);

    expect(
      await ethers.provider.getBalance(await marketplace.getAddress()),
    ).to.equal(total);

    expect(lower(await bookingNFT.ownerOf(1))).to.equal(lower(q.recipient));
    expect(lower(await bookingNFT.ownerOf(2))).to.equal(lower(q.recipient));

    const b1 = await bookingNFT.booking(1);
    const b2 = await bookingNFT.booking(2);

    expect(lower(b1.provider)).to.equal(lower(provider1.address));
    expect(b1.transferable).to.equal(true);

    expect(lower(b2.provider)).to.equal(lower(provider2.address));
    expect(b2.transferable).to.equal(false);
  });

  it("purchase (native): payer must be msg.sender, msg.value must match", async function () {
    const {
      marketplace,
      chainId,
      payer,
      relayer,
      quoteSigner,
      provider1,
      provider2,
    } = await networkHelpers.loadFixture(deployFixture);

    const now = BigInt(await networkHelpers.time.latest());
    const items = makeItems(now, provider1.address, provider2.address);
    const total = items[0].price + items[1].price;

    const q: Quote = {
      payer: payer.address,
      recipient: payer.address,
      paymentToken: ethers.ZeroAddress,
      totalAmount: total,
      nonce: 1n,
      expiresAt: now + 3600n,
    };

    const { signature } = await signQuote({
      marketplaceAddress: await marketplace.getAddress(),
      chainId,
      quoteSigner,
      q,
      items: [...items],
    });

    await expect(
      marketplace
        .connect(relayer)
        .purchase(q, [...items], signature, { value: total }),
    ).to.be.revertedWith("native payer must be caller");

    await expect(
      marketplace
        .connect(payer)
        .purchase(q, [...items], signature, { value: total - 1n }),
    ).to.be.revertedWith("bad msg.value");
  });

  it("quote validation: expired, recipient=0, nonce reuse, and invalid signature", async function () {
    const { marketplace, chainId, payer, quoteSigner, provider1, provider2 } =
      await networkHelpers.loadFixture(deployFixture);

    const now = BigInt(await networkHelpers.time.latest());
    const items = makeItems(now, provider1.address, provider2.address);
    const total = items[0].price + items[1].price;

    const qExpired: Quote = {
      payer: payer.address,
      recipient: payer.address,
      paymentToken: ethers.ZeroAddress,
      totalAmount: total,
      nonce: 1n,
      expiresAt: now - 1n,
    };

    const { signature: sigExpired } = await signQuote({
      marketplaceAddress: await marketplace.getAddress(),
      chainId,
      quoteSigner,
      q: qExpired,
      items: [...items],
    });

    await expect(
      marketplace
        .connect(payer)
        .purchase(qExpired, [...items], sigExpired, { value: total }),
    ).to.be.revertedWith("quote expired");

    const qBadRecipient: Quote = {
      payer: payer.address,
      recipient: ethers.ZeroAddress,
      paymentToken: ethers.ZeroAddress,
      totalAmount: total,
      nonce: 2n,
      expiresAt: now + 3600n,
    };

    const { signature: sigBadRecipient } = await signQuote({
      marketplaceAddress: await marketplace.getAddress(),
      chainId,
      quoteSigner,
      q: qBadRecipient,
      items: [...items],
    });

    await expect(
      marketplace
        .connect(payer)
        .purchase(qBadRecipient, [...items], sigBadRecipient, { value: total }),
    ).to.be.revertedWith("recipient=0");

    // invalid signature: sign with different total
    const q: Quote = {
      payer: payer.address,
      recipient: payer.address,
      paymentToken: ethers.ZeroAddress,
      totalAmount: total,
      nonce: 3n,
      expiresAt: now + 3600n,
    };

    const { signature } = await signQuote({
      marketplaceAddress: await marketplace.getAddress(),
      chainId,
      quoteSigner,
      q: { ...q, totalAmount: total + 1n },
      items: [...items],
    });

    await expect(
      marketplace
        .connect(payer)
        .purchase(q, [...items], signature, { value: total }),
    ).to.be.revertedWith("invalid quote sig");
  });

  it("purchase: nonce replay protection", async function () {
    const { marketplace, chainId, payer, quoteSigner, provider1, provider2 } =
      await networkHelpers.loadFixture(deployFixture);

    const now = BigInt(await networkHelpers.time.latest());
    const items = makeItems(now, provider1.address, provider2.address);
    const total = items[0].price + items[1].price;

    const q: Quote = {
      payer: payer.address,
      recipient: payer.address,
      paymentToken: ethers.ZeroAddress,
      totalAmount: total,
      nonce: 99n,
      expiresAt: now + 3600n,
    };

    const { signature } = await signQuote({
      marketplaceAddress: await marketplace.getAddress(),
      chainId,
      quoteSigner,
      q,
      items: [...items],
    });

    await marketplace
      .connect(payer)
      .purchase(q, [...items], signature, { value: total });

    await expect(
      marketplace
        .connect(payer)
        .purchase(q, [...items], signature, { value: total }),
    ).to.be.revertedWith("nonce used");
  });

  it("purchase (ERC20): works with approvals; msg.sender can differ from payer; msg.value must be 0", async function () {
    const {
      marketplace,
      bookingNFT,
      erc20,
      chainId,
      payer,
      relayer,
      quoteSigner,
      feeRecipient,
      provider1,
      provider2,
      protocolFeeBps,
    } = await networkHelpers.loadFixture(deployFixture);

    const now = BigInt(await networkHelpers.time.latest());
    const items = makeItems(now, provider1.address, provider2.address);
    const total = items[0].price + items[1].price;

    await erc20.connect(relayer).mint(payer.address, total);
    await erc20.connect(payer).approve(await marketplace.getAddress(), total);

    const q: Quote = {
      payer: payer.address,
      recipient: payer.address,
      paymentToken: await erc20.getAddress(),
      totalAmount: total,
      nonce: 5n,
      expiresAt: now + 3600n,
    };

    const { signature } = await signQuote({
      marketplaceAddress: await marketplace.getAddress(),
      chainId,
      quoteSigner,
      q,
      items: [...items],
    });

    await expect(
      marketplace
        .connect(payer)
        .purchase(q, [...items], signature, { value: 1n }),
    ).to.be.revertedWith("no msg.value with ERC20");

    await marketplace.connect(relayer).purchase(q, [...items], signature);

    expect(await erc20.balanceOf(await marketplace.getAddress())).to.equal(
      total,
    );

    const fee1 = (items[0].price * protocolFeeBps) / 10_000n;
    const fee2 = (items[1].price * protocolFeeBps) / 10_000n;

    expect(
      await marketplace.pending(feeRecipient.address, await erc20.getAddress()),
    ).to.equal(fee1 + fee2);

    expect(lower(await bookingNFT.ownerOf(1))).to.equal(lower(payer.address));
    expect(lower(await bookingNFT.ownerOf(2))).to.equal(lower(payer.address));
  });

  it("purchase (ERC20): rejects fee-on-transfer tokens (nonce not consumed)", async function () {
    const {
      marketplace,
      feeToken,
      chainId,
      payer,
      quoteSigner,
      provider1,
      provider2,
    } = await networkHelpers.loadFixture(deployFixture);

    const now = BigInt(await networkHelpers.time.latest());
    const items = makeItems(now, provider1.address, provider2.address);
    const total = items[0].price + items[1].price;

    await feeToken.connect(payer).mint(payer.address, total);
    await feeToken
      .connect(payer)
      .approve(await marketplace.getAddress(), total);

    const q: Quote = {
      payer: payer.address,
      recipient: payer.address,
      paymentToken: await feeToken.getAddress(),
      totalAmount: total,
      nonce: 1n,
      expiresAt: now + 3600n,
    };

    const { signature } = await signQuote({
      marketplaceAddress: await marketplace.getAddress(),
      chainId,
      quoteSigner,
      q,
      items: [...items],
    });

    await expect(
      marketplace.connect(payer).purchase(q, [...items], signature),
    ).to.be.revertedWith("fee-on-transfer not supported");

    expect(await marketplace.nonceUsed(q.payer, q.nonce)).to.equal(false);
  });

  it("purchase: reverts on provider=0 and bad total; nonce not consumed", async function () {
    const { marketplace, chainId, payer, quoteSigner, provider1 } =
      await networkHelpers.loadFixture(deployFixture);

    const now = BigInt(await networkHelpers.time.latest());

    const badProviderItems: LineItem[] = [
      {
        serviceType: 1n,
        start: now + 1n,
        end: now + 2n,
        units: 1n,
        provider: ethers.ZeroAddress,
        price: 100n,
        offchainRef: ethers.keccak256(ethers.toUtf8Bytes("x")),
        metadataHash: ethers.keccak256(ethers.toUtf8Bytes("y")),
        transferable: true,
      },
    ];

    const qProvider0: Quote = {
      payer: payer.address,
      recipient: payer.address,
      paymentToken: ethers.ZeroAddress,
      totalAmount: 100n,
      nonce: 10n,
      expiresAt: now + 3600n,
    };

    const { signature: sig0 } = await signQuote({
      marketplaceAddress: await marketplace.getAddress(),
      chainId,
      quoteSigner,
      q: qProvider0,
      items: badProviderItems,
    });

    await expect(
      marketplace
        .connect(payer)
        .purchase(qProvider0, badProviderItems, sig0, { value: 100n }),
    ).to.be.revertedWith("provider=0");

    expect(
      await marketplace.nonceUsed(qProvider0.payer, qProvider0.nonce),
    ).to.equal(false);

    const okItems: LineItem[] = [
      {
        serviceType: 1n,
        start: 0n,
        end: 0n,
        units: 1n,
        provider: provider1.address,
        price: 100n,
        offchainRef: ethers.keccak256(ethers.toUtf8Bytes("a")),
        metadataHash: ethers.keccak256(ethers.toUtf8Bytes("b")),
        transferable: true,
      },
    ];

    const qBadTotal: Quote = {
      payer: payer.address,
      recipient: payer.address,
      paymentToken: ethers.ZeroAddress,
      totalAmount: 99n,
      nonce: 11n,
      expiresAt: now + 3600n,
    };

    const { signature: sigBadTotal } = await signQuote({
      marketplaceAddress: await marketplace.getAddress(),
      chainId,
      quoteSigner,
      q: qBadTotal,
      items: okItems,
    });

    await expect(
      marketplace
        .connect(payer)
        .purchase(qBadTotal, okItems, sigBadTotal, { value: 99n }),
    ).to.be.revertedWith("bad total");

    expect(
      await marketplace.nonceUsed(qBadTotal.payer, qBadTotal.nonce),
    ).to.equal(false);
  });

  it("withdraw: reverts when nothing pending; works for ERC20 and native", async function () {
    const {
      marketplace,
      chainId,
      payer,
      quoteSigner,
      erc20,
      feeRecipient,
      provider1,
      provider2,
    } = await networkHelpers.loadFixture(deployFixture);

    await expect(
      marketplace.connect(payer).withdraw(ethers.ZeroAddress),
    ).to.be.revertedWith("nothing to withdraw");

    // native purchase => pending native
    const now = BigInt(await networkHelpers.time.latest());
    const items = makeItems(now, provider1.address, provider2.address);
    const total = items[0].price + items[1].price;

    const q: Quote = {
      payer: payer.address,
      recipient: payer.address,
      paymentToken: ethers.ZeroAddress,
      totalAmount: total,
      nonce: 21n,
      expiresAt: now + 3600n,
    };

    const { signature } = await signQuote({
      marketplaceAddress: await marketplace.getAddress(),
      chainId,
      quoteSigner,
      q,
      items: [...items],
    });

    await marketplace
      .connect(payer)
      .purchase(q, [...items], signature, { value: total });

    const contractBalBefore = await ethers.provider.getBalance(
      await marketplace.getAddress(),
    );
    expect(contractBalBefore).to.equal(total);

    const p1Pending = await marketplace.pending(
      provider1.address,
      ethers.ZeroAddress,
    );

    await expect(marketplace.connect(provider1).withdraw(ethers.ZeroAddress))
      .to.emit(marketplace, "Withdrawal")
      .withArgs(provider1.address, ethers.ZeroAddress, p1Pending);

    expect(
      await marketplace.pending(provider1.address, ethers.ZeroAddress),
    ).to.equal(0n);

    const contractBalAfter = await ethers.provider.getBalance(
      await marketplace.getAddress(),
    );
    expect(contractBalAfter).to.equal(contractBalBefore - p1Pending);

    // ERC20 purchase => pending ERC20
    const ercTotal = 5000n;
    await erc20.connect(payer).mint(payer.address, ercTotal);
    await erc20
      .connect(payer)
      .approve(await marketplace.getAddress(), ercTotal);

    const oneItem: LineItem[] = [
      {
        serviceType: 4n,
        start: 0n,
        end: 0n,
        units: 1n,
        provider: provider2.address,
        price: 5000n,
        offchainRef: ethers.keccak256(ethers.toUtf8Bytes("erc20-off")),
        metadataHash: ethers.keccak256(ethers.toUtf8Bytes("erc20-meta")),
        transferable: true,
      },
    ];

    const q2: Quote = {
      payer: payer.address,
      recipient: payer.address,
      paymentToken: await erc20.getAddress(),
      totalAmount: 5000n,
      nonce: 22n,
      expiresAt: now + 3600n,
    };

    const { signature: sig2 } = await signQuote({
      marketplaceAddress: await marketplace.getAddress(),
      chainId,
      quoteSigner,
      q: q2,
      items: oneItem,
    });

    await marketplace.connect(payer).purchase(q2, oneItem, sig2);

    const provider2Pending = await marketplace.pending(
      provider2.address,
      await erc20.getAddress(),
    );
    const provider2BalBefore = await erc20.balanceOf(provider2.address);

    await marketplace.connect(provider2).withdraw(await erc20.getAddress());

    expect(
      await marketplace.pending(provider2.address, await erc20.getAddress()),
    ).to.equal(0n);
    expect(await erc20.balanceOf(provider2.address)).to.equal(
      provider2BalBefore + provider2Pending,
    );

    const feePending = await marketplace.pending(
      feeRecipient.address,
      await erc20.getAddress(),
    );
    if (feePending > 0n) {
      const feeBalBefore = await erc20.balanceOf(feeRecipient.address);
      await marketplace
        .connect(feeRecipient)
        .withdraw(await erc20.getAddress());
      expect(await erc20.balanceOf(feeRecipient.address)).to.equal(
        feeBalBefore + feePending,
      );
    }
  });

  it("purchaseWithPermit2: validates flags; works end-to-end with MockPermit2", async function () {
    const {
      marketplace,
      erc20,
      permit2,
      chainId,
      payer,
      quoteSigner,
      provider1,
      provider2,
    } = await networkHelpers.loadFixture(deployFixture);

    const now = BigInt(await networkHelpers.time.latest());
    const items = makeItems(now, provider1.address, provider2.address);
    const total = items[0].price + items[1].price;

    await erc20.connect(payer).mint(payer.address, total);

    // approve Permit2 mock (NOT marketplace)
    await erc20.connect(payer).approve(await permit2.getAddress(), total);

    const q: Quote = {
      payer: payer.address,
      recipient: payer.address,
      paymentToken: await erc20.getAddress(),
      totalAmount: total,
      nonce: 50n,
      expiresAt: now + 3600n,
    };

    const { signature } = await signQuote({
      marketplaceAddress: await marketplace.getAddress(),
      chainId,
      quoteSigner,
      q,
      items: [...items],
    });

    const permit = {
      permitted: { token: await erc20.getAddress(), amount: total },
      nonce: 1n,
      deadline: now + 3600n,
    };

    await marketplace
      .connect(payer)
      .purchaseWithPermit2(q, [...items], signature, permit, "0x");

    expect(await erc20.balanceOf(await marketplace.getAddress())).to.equal(
      total,
    );
  });

  it("purchaseWithPermit2: reverts for disabled, native token, token mismatch, amount too low", async function () {
    const { admin, bookingNFT, quoteSigner, feeRecipient, marketplace, erc20 } =
      await networkHelpers.loadFixture(deployFixture);

    // disabled
    const { instance: marketplaceNoPermit2 } = await deployUupsProxy(
      "ServiceMarketplace",
      [
        admin.address,
        0,
        await bookingNFT.getAddress(),
        quoteSigner.address,
        feeRecipient.address,
        200n,
        ethers.ZeroAddress,
      ],
    );

    const now = BigInt(await networkHelpers.time.latest());

    const qNative: Quote = {
      payer: admin.address,
      recipient: admin.address,
      paymentToken: ethers.ZeroAddress,
      totalAmount: 0n,
      nonce: 1n,
      expiresAt: now + 3600n,
    };

    await expect(
      marketplaceNoPermit2
        .connect(admin)
        .purchaseWithPermit2(
          qNative,
          [],
          "0x",
          {
            permitted: { token: ethers.ZeroAddress, amount: 0n },
            nonce: 0n,
            deadline: now + 3600n,
          },
          "0x",
        ),
    ).to.be.revertedWith("permit2 disabled");

    // native not supported
    await expect(
      marketplace
        .connect(admin)
        .purchaseWithPermit2(
          qNative,
          [],
          "0x",
          {
            permitted: { token: ethers.ZeroAddress, amount: 0n },
            nonce: 0n,
            deadline: now + 3600n,
          },
          "0x",
        ),
    ).to.be.revertedWith("native not supported with permit2");

    // token mismatch
    const qErc20: Quote = {
      payer: admin.address,
      recipient: admin.address,
      paymentToken: await erc20.getAddress(),
      totalAmount: 1n,
      nonce: 2n,
      expiresAt: now + 3600n,
    };

    await expect(
      marketplace
        .connect(admin)
        .purchaseWithPermit2(
          qErc20,
          [],
          "0x",
          {
            permitted: { token: ethers.ZeroAddress, amount: 1n },
            nonce: 0n,
            deadline: now + 3600n,
          },
          "0x",
        ),
    ).to.be.revertedWith("permit token mismatch");

    // amount too low
    await expect(
      marketplace
        .connect(admin)
        .purchaseWithPermit2(
          qErc20,
          [],
          "0x",
          {
            permitted: { token: await erc20.getAddress(), amount: 0n },
            nonce: 0n,
            deadline: now + 3600n,
          },
          "0x",
        ),
    ).to.be.revertedWith("permit amount too low");
  });

  it("EIP-1271 quote signer supported (SignatureChecker): AlwaysValid1271Signer allows dummy signature", async function () {
    const { marketplace, erc20, payer, admin, provider1 } =
      await networkHelpers.loadFixture(deployFixture);

    const signer1271 = await ethers.deployContract("AlwaysValid1271Signer", []);

    await marketplace
      .connect(admin)
      .setQuoteSigner(await signer1271.getAddress());

    const now = BigInt(await networkHelpers.time.latest());

    const items: LineItem[] = [
      {
        serviceType: 4n,
        start: 0n,
        end: 0n,
        units: 1n,
        provider: provider1.address,
        price: 777n,
        offchainRef: ethers.keccak256(ethers.toUtf8Bytes("x")),
        metadataHash: ethers.keccak256(ethers.toUtf8Bytes("y")),
        transferable: true,
      },
    ];

    const total = 777n;

    await erc20.connect(payer).mint(payer.address, total);
    await erc20.connect(payer).approve(await marketplace.getAddress(), total);

    const q: Quote = {
      payer: payer.address,
      recipient: payer.address,
      paymentToken: await erc20.getAddress(),
      totalAmount: total,
      nonce: 123n,
      expiresAt: now + 3600n,
    };

    await marketplace.connect(payer).purchase(q, items, "0x1234");

    expect(await erc20.balanceOf(await marketplace.getAddress())).to.equal(
      total,
    );
  });

  it("withdraw reentrancy attempt: ReentrantWithdrawer causes revert and pending is preserved; succeeds when not reentering", async function () {
    const { marketplace, chainId, payer, quoteSigner, admin } =
      await networkHelpers.loadFixture(deployFixture);

    const attacker = await ethers.deployContract("ReentrantWithdrawer", [
      await marketplace.getAddress(),
    ]);

    const now = BigInt(await networkHelpers.time.latest());

    const items: LineItem[] = [
      {
        serviceType: 1n,
        start: now + 1n,
        end: now + 2n,
        units: 1n,
        provider: await attacker.getAddress(),
        price: 1000n,
        offchainRef: ethers.keccak256(ethers.toUtf8Bytes("atk")),
        metadataHash: ethers.keccak256(ethers.toUtf8Bytes("atk2")),
        transferable: true,
      },
    ];

    const q: Quote = {
      payer: payer.address,
      recipient: payer.address,
      paymentToken: ethers.ZeroAddress,
      totalAmount: 1000n,
      nonce: 777n,
      expiresAt: now + 3600n,
    };

    const { signature } = await signQuote({
      marketplaceAddress: await marketplace.getAddress(),
      chainId,
      quoteSigner,
      q,
      items,
    });

    await marketplace
      .connect(payer)
      .purchase(q, items, signature, { value: 1000n });

    const pendingBefore = await marketplace.pending(
      await attacker.getAddress(),
      ethers.ZeroAddress,
    );
    expect(pendingBefore).to.be.gt(0n);

    await attacker.connect(admin).setReenter(true);

    await expect(
      attacker.connect(admin).callWithdraw(ethers.ZeroAddress),
    ).to.be.revertedWithCustomError(
      marketplace,
      "ReentrancyGuardReentrantCall",
    );

    expect(
      await marketplace.pending(
        await attacker.getAddress(),
        ethers.ZeroAddress,
      ),
    ).to.equal(pendingBefore);

    await attacker.connect(admin).setReenter(false);
    await attacker.connect(admin).callWithdraw(ethers.ZeroAddress);

    expect(
      await marketplace.pending(
        await attacker.getAddress(),
        ethers.ZeroAddress,
      ),
    ).to.equal(0n);

    const attackerBal = await ethers.provider.getBalance(
      await attacker.getAddress(),
    );
    expect(attackerBal).to.be.gt(0n);
  });
});
