import { expect } from "chai";
import hre from "hardhat";

const { ethers, networkHelpers } = await hre.network.connect();

function lower(a: string) {
  return a.toLowerCase();
}

// IERC5192 interfaceId = selector of locked(uint256) since it has 1 function
const IERC5192_ID = ethers.id("locked(uint256)").slice(0, 10);

describe("ServiceBookingNFT", function () {
  async function deployFixture() {
    const [admin, alice, bob, minter] = await ethers.getSigners();

    const nftImpl = await ethers.deployContract("ServiceBookingNFT");
    const initData = nftImpl.interface.encodeFunctionData("initialize", [
      admin.address,
      0, // adminDelay
      "Service Booking NFT",
      "SBK",
      "ipfs://base/",
    ]);
    const proxy = await ethers.deployContract("OpenZeppelinERC1967Proxy", [
      await nftImpl.getAddress(),
      initData,
    ]);
    const nft = await ethers.getContractAt(
      "ServiceBookingNFT",
      await proxy.getAddress(),
    );

    const MINTER_ROLE = await nft.MINTER_ROLE();
    const MANAGER_ROLE = await nft.MANAGER_ROLE();
    const PAUSER_ROLE = await nft.PAUSER_ROLE();

    return {
      admin,
      alice,
      bob,
      minter,
      nft,
      nftImpl,
      MINTER_ROLE,
      MANAGER_ROLE,
      PAUSER_ROLE,
    };
  }

  function sampleInput(overrides: Partial<any> = {}) {
    return {
      serviceType: 1, // RENT_DAILY
      start: 1000,
      end: 2000,
      units: 3,
      provider: "0x000000000000000000000000000000000000dEaD",
      offchainRef: ethers.keccak256(ethers.toUtf8Bytes("offchain-ref-1")),
      metadataHash: ethers.keccak256(ethers.toUtf8Bytes("metadata-1")),
      transferable: true,
      ...overrides,
    };
  }

  it("deployment: assigns MANAGER_ROLE & PAUSER_ROLE to default admin; supports interfaces", async function () {
    const { nft, admin, MANAGER_ROLE, PAUSER_ROLE } = await networkHelpers.loadFixture(deployFixture);

    expect(await nft.hasRole(MANAGER_ROLE, admin.address)).to.equal(true);
    expect(await nft.hasRole(PAUSER_ROLE, admin.address)).to.equal(true);

    // ERC-721 interface id
    expect(await nft.supportsInterface("0x80ac58cd")).to.equal(true);

    // ERC-4906
    expect(await nft.supportsInterface("0x49064906")).to.equal(true);

    // ERC-5192
    expect(await nft.supportsInterface(IERC5192_ID)).to.equal(true);

    // sanity: random interface id is false
    expect(await nft.supportsInterface("0xffffffff")).to.equal(false);
  });

  it("UUPS: initializer cannot be called twice", async function () {
    const { nft, admin } = await networkHelpers.loadFixture(deployFixture);

    await expect(
      nft.initialize(
        admin.address,
        0,
        "Service Booking NFT",
        "SBK",
        "ipfs://base/",
      ),
    ).to.be.revertedWithCustomError(nft, "InvalidInitialization");
  });

  it("UUPS: only DEFAULT_ADMIN_ROLE can upgrade and state is preserved", async function () {
    const { nft, admin, alice, minter, MINTER_ROLE } =
      await networkHelpers.loadFixture(deployFixture);

    await nft.connect(admin).grantRole(MINTER_ROLE, minter.address);
    await nft.connect(minter).mint(alice.address, sampleInput());
    expect(await nft.tokenURI(1)).to.equal("ipfs://base/1");

    const v2Impl = await ethers.deployContract("ServiceBookingNFTV2Mock");
    const DEFAULT_ADMIN_ROLE = await nft.DEFAULT_ADMIN_ROLE();

    await expect(
      nft.connect(alice).upgradeToAndCall(await v2Impl.getAddress(), "0x"),
    )
      .to.be.revertedWithCustomError(nft, "AccessControlUnauthorizedAccount")
      .withArgs(alice.address, DEFAULT_ADMIN_ROLE);

    await nft
      .connect(admin)
      .upgradeToAndCall(await v2Impl.getAddress(), "0x");

    const nftV2 = await ethers.getContractAt(
      "ServiceBookingNFTV2Mock",
      await nft.getAddress(),
    );

    expect(await nftV2.version()).to.equal(2n);
    expect(lower(await nft.ownerOf(1))).to.equal(lower(alice.address));
    expect(await nft.tokenURI(1)).to.equal("ipfs://base/1");
  });

  it("booking()/locked() revert for non-existent tokenId", async function () {
    const { nft } = await networkHelpers.loadFixture(deployFixture);

    await expect(nft.booking(1)).to.be.revertedWithCustomError(nft, "ERC721NonexistentToken").withArgs(1);
    await expect(nft.locked(1)).to.be.revertedWithCustomError(nft, "ERC721NonexistentToken").withArgs(1);
  });

  it("only MINTER_ROLE can mint and mintBatch", async function () {
    const { nft, alice, MINTER_ROLE } = await networkHelpers.loadFixture(deployFixture);

    const input = sampleInput();

    await expect(nft.connect(alice).mint(alice.address, input))
      .to.be.revertedWithCustomError(nft, "AccessControlUnauthorizedAccount")
      .withArgs(alice.address, MINTER_ROLE);

    await expect(nft.connect(alice).mintBatch(alice.address, [input]))
      .to.be.revertedWithCustomError(nft, "AccessControlUnauthorizedAccount")
      .withArgs(alice.address, MINTER_ROLE);
  });

  it("mint: stores booking data, status=PENDING, tokenURI uses baseURI, emits Unlocked when transferable", async function () {
    const { nft, admin, alice, minter, MINTER_ROLE } = await networkHelpers.loadFixture(deployFixture);

    await nft.connect(admin).grantRole(MINTER_ROLE, minter.address);

    const input = sampleInput({ transferable: true });

    await expect(nft.connect(minter).mint(alice.address, input)).to.emit(nft, "Unlocked").withArgs(1);

    expect(lower(await nft.ownerOf(1))).to.equal(lower(alice.address));

    const data = await nft.booking(1);

    expect(data.status).to.equal(0); // PENDING
    expect(data.serviceType).to.equal(input.serviceType);
    expect(data.start).to.equal(input.start);
    expect(data.end).to.equal(input.end);
    expect(data.units).to.equal(input.units);
    expect(lower(data.provider)).to.equal(lower(input.provider));
    expect(data.offchainRef).to.equal(input.offchainRef);
    expect(data.metadataHash).to.equal(input.metadataHash);
    expect(data.transferable).to.equal(true);

    expect(await nft.locked(1)).to.equal(false);
    expect(await nft.tokenURI(1)).to.equal("ipfs://base/1");
  });

  it("mint: emits Locked when transferable=false, and transfer is blocked by TransferLocked", async function () {
    const { nft, admin, alice, bob, minter, MINTER_ROLE } = await networkHelpers.loadFixture(deployFixture);

    await nft.connect(admin).grantRole(MINTER_ROLE, minter.address);

    const input = sampleInput({ transferable: false });

    await expect(nft.connect(minter).mint(alice.address, input)).to.emit(nft, "Locked").withArgs(1);

    expect(await nft.locked(1)).to.equal(true);

    await expect(nft.connect(alice).transferFrom(alice.address, bob.address, 1))
      .to.be.revertedWithCustomError(nft, "TransferLocked")
      .withArgs(1);
  });

  it("mintBatch: mints sequential tokenIds and stores per-token data", async function () {
    const { nft, admin, alice, minter, MINTER_ROLE } = await networkHelpers.loadFixture(deployFixture);

    await nft.connect(admin).grantRole(MINTER_ROLE, minter.address);

    const inputs = [
      sampleInput({ serviceType: 0, transferable: true, offchainRef: ethers.keccak256(ethers.toUtf8Bytes("a")) }),
      sampleInput({ serviceType: 4, transferable: false, offchainRef: ethers.keccak256(ethers.toUtf8Bytes("b")) }),
      sampleInput({ serviceType: 3, transferable: true, offchainRef: ethers.keccak256(ethers.toUtf8Bytes("c")) }),
    ];

    await nft.connect(minter).mintBatch(alice.address, inputs);

    expect(lower(await nft.ownerOf(1))).to.equal(lower(alice.address));
    expect(lower(await nft.ownerOf(2))).to.equal(lower(alice.address));
    expect(lower(await nft.ownerOf(3))).to.equal(lower(alice.address));

    const b1 = await nft.booking(1);
    const b2 = await nft.booking(2);
    const b3 = await nft.booking(3);

    expect(b1.serviceType).to.equal(0);
    expect(b1.transferable).to.equal(true);

    expect(b2.serviceType).to.equal(4);
    expect(b2.transferable).to.equal(false);

    expect(b3.serviceType).to.equal(3);
    expect(b3.transferable).to.equal(true);

    expect(await nft.tokenURI(3)).to.equal("ipfs://base/3");
  });

  it("pause blocks mint and transfers (EnforcedPause)", async function () {
    const { nft, admin, alice, bob, minter, MINTER_ROLE } = await networkHelpers.loadFixture(deployFixture);

    await nft.connect(admin).grantRole(MINTER_ROLE, minter.address);

    // mint a TRANSFERABLE token so pause hits Pausable check, not TransferLocked
    await nft.connect(minter).mint(alice.address, sampleInput({ transferable: true }));

    await nft.connect(admin).pause();
    expect(await nft.paused()).to.equal(true);

    await expect(nft.connect(minter).mint(alice.address, sampleInput())).to.be.revertedWithCustomError(nft, "EnforcedPause");
    await expect(nft.connect(alice).transferFrom(alice.address, bob.address, 1)).to.be.revertedWithCustomError(nft, "EnforcedPause");

    await nft.connect(admin).unpause();
    expect(await nft.paused()).to.equal(false);

    await nft.connect(alice).transferFrom(alice.address, bob.address, 1);
    expect(lower(await nft.ownerOf(1))).to.equal(lower(bob.address));
  });

  it("setStatus & setMetadataHash: only MANAGER_ROLE, emits MetadataUpdate, reverts for missing token", async function () {
    const { nft, admin, alice, minter, MINTER_ROLE, MANAGER_ROLE } = await networkHelpers.loadFixture(deployFixture);

    await nft.connect(admin).grantRole(MINTER_ROLE, minter.address);
    await nft.connect(minter).mint(alice.address, sampleInput());

    await expect(nft.connect(alice).setStatus(1, 1))
      .to.be.revertedWithCustomError(nft, "AccessControlUnauthorizedAccount")
      .withArgs(alice.address, MANAGER_ROLE);

    await expect(nft.connect(admin).setStatus(1, 1)).to.emit(nft, "MetadataUpdate").withArgs(1);

    const after1 = await nft.booking(1);
    expect(after1.status).to.equal(1); // CONFIRMED

    const newHash = ethers.keccak256(ethers.toUtf8Bytes("new-hash"));

    await expect(nft.connect(admin).setMetadataHash(1, newHash)).to.emit(nft, "MetadataUpdate").withArgs(1);

    const after2 = await nft.booking(1);
    expect(after2.metadataHash).to.equal(newHash);

    await expect(nft.connect(admin).setStatus(999, 1)).to.be.revertedWithCustomError(nft, "ERC721NonexistentToken").withArgs(999);
  });

  it("setTransferable: toggles lock/unlock, emits Locked/Unlocked + MetadataUpdate; no-op emits nothing", async function () {
    const { nft, admin, alice, bob, minter, MINTER_ROLE } = await networkHelpers.loadFixture(deployFixture);

    await nft.connect(admin).grantRole(MINTER_ROLE, minter.address);

    await nft.connect(minter).mint(alice.address, sampleInput({ transferable: false }));
    expect(await nft.locked(1)).to.equal(true);

    await expect(nft.connect(admin).setTransferable(1, true))
      .to.emit(nft, "Unlocked").withArgs(1)
      .and.to.emit(nft, "MetadataUpdate").withArgs(1);

    expect(await nft.locked(1)).to.equal(false);

    await nft.connect(alice).transferFrom(alice.address, bob.address, 1);
    expect(lower(await nft.ownerOf(1))).to.equal(lower(bob.address));

    await expect(nft.connect(admin).setTransferable(1, false))
      .to.emit(nft, "Locked").withArgs(1)
      .and.to.emit(nft, "MetadataUpdate").withArgs(1);

    // no-op: same value emits nothing
    await expect(nft.connect(admin).setTransferable(1, false)).to.not.emit(nft, "MetadataUpdate");
    await expect(nft.connect(admin).setTransferable(1, false)).to.not.emit(nft, "Locked");
    await expect(nft.connect(admin).setTransferable(1, false)).to.not.emit(nft, "Unlocked");
  });

  it("setBaseURI emits BatchMetadataUpdate; edge case with 0 mints emits (1,0)", async function () {
    const { nft, admin } = await networkHelpers.loadFixture(deployFixture);

    await expect(nft.connect(admin).setBaseURI("ipfs://newbase/"))
      .to.emit(nft, "BatchMetadataUpdate")
      .withArgs(1, 0);
  });

  it("setBaseURI updates tokenURI for existing tokens and emits BatchMetadataUpdate(1,lastId)", async function () {
    const { nft, admin, alice, minter, MINTER_ROLE } = await networkHelpers.loadFixture(deployFixture);

    await nft.connect(admin).grantRole(MINTER_ROLE, minter.address);

    await nft.connect(minter).mint(alice.address, sampleInput());
    await nft.connect(minter).mint(alice.address, sampleInput({ offchainRef: ethers.keccak256(ethers.toUtf8Bytes("x2")) }));

    expect(await nft.tokenURI(1)).to.equal("ipfs://base/1");
    expect(await nft.tokenURI(2)).to.equal("ipfs://base/2");

    await expect(nft.connect(admin).setBaseURI("ipfs://new/"))
      .to.emit(nft, "BatchMetadataUpdate")
      .withArgs(1, 2);

    expect(await nft.tokenURI(1)).to.equal("ipfs://new/1");
    expect(await nft.tokenURI(2)).to.equal("ipfs://new/2");
  });
});
