// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Initializable} from "@openzeppelin/contracts/proxy/utils/Initializable.sol";
import {UUPSUpgradeable} from "@openzeppelin/contracts/proxy/utils/UUPSUpgradeable.sol";
import {ERC721Upgradeable} from "@openzeppelin/contracts-upgradeable/token/ERC721/ERC721Upgradeable.sol";
import {ERC721PausableUpgradeable} from "@openzeppelin/contracts-upgradeable/token/ERC721/extensions/ERC721PausableUpgradeable.sol";
import {AccessControlDefaultAdminRulesUpgradeable} from "@openzeppelin/contracts-upgradeable/access/extensions/AccessControlDefaultAdminRulesUpgradeable.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";

/// @dev ERC-5192 minimal interface (lockable / soulbound semantics)
interface IERC5192 {
    event Locked(uint256 tokenId);
    event Unlocked(uint256 tokenId);
    function locked(uint256 tokenId) external view returns (bool);
}

/// @title ServiceBookingNFT
/// @notice ERC-721 booking receipts for: Buy RE, Rent RE (daily/monthly), Flights, Activities.
/// @dev Implements ERC-4906 (metadata update events) and ERC-5192 (lock/unlock).
contract ServiceBookingNFT is
    Initializable,
    ERC721Upgradeable,
    ERC721PausableUpgradeable,
    AccessControlDefaultAdminRulesUpgradeable,
    UUPSUpgradeable,
    IERC5192
{
    using Strings for uint256;

    // --- Roles ---
    bytes32 public constant MINTER_ROLE  = keccak256("MINTER_ROLE");   // Marketplace
    bytes32 public constant MANAGER_ROLE = keccak256("MANAGER_ROLE");  // Ops backend / admin
    bytes32 public constant PAUSER_ROLE  = keccak256("PAUSER_ROLE");

    // --- Standards / interface IDs ---
    // ERC-4906 requires supportsInterface(0x49064906) and defines these events
    bytes4 private constant _INTERFACE_ID_ERC4906 = 0x49064906;

    // --- Errors ---
    error TransferLocked(uint256 tokenId);

    // --- Enums ---
    enum ServiceType {
        BUY_REAL_ESTATE,
        RENT_DAILY,
        RENT_MONTHLY,
        FLIGHT,
        ACTIVITY
    }

    enum Status {
        PENDING,
        CONFIRMED,
        CANCELLED,
        FULFILLED,
        REFUNDED
    }

    // --- Data ---
    struct BookingData {
        ServiceType serviceType;
        Status status;
        uint64 start;        // optional (0 if not applicable)
        uint64 end;          // optional (0 if not applicable)
        uint32 units;        // nights, months, seats, tickets, etc.
        address provider;    // who ultimately provides the service / payout address
        bytes32 offchainRef; // booking ID/reference in your backend (no PII)
        bytes32 metadataHash;// commitment to off-chain metadata JSON/encrypted blob
        bool transferable;   // if false => locked (ERC-5192)
    }

    struct BookingInput {
        ServiceType serviceType;
        uint64 start;
        uint64 end;
        uint32 units;
        address provider;
        bytes32 offchainRef;
        bytes32 metadataHash;
        bool transferable;
    }

    uint256 private _nextId = 1;
    string private _baseTokenURI;

    mapping(uint256 => BookingData) private _booking;

    // --- ERC-4906 events ---
    event MetadataUpdate(uint256 _tokenId);
    event BatchMetadataUpdate(uint256 _fromTokenId, uint256 _toTokenId);

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    function initialize(
        address defaultAdmin,
        uint48 adminDelay,
        string memory name_,
        string memory symbol_,
        string memory baseURI_
    )
        external
        initializer
    {
        __ERC721_init(name_, symbol_);
        __ERC721Pausable_init();
        __AccessControlDefaultAdminRules_init(adminDelay, defaultAdmin);

        _nextId = 1;
        _baseTokenURI = baseURI_;

        // Give the admin operational roles too (you can distribute these later)
        _grantRole(MANAGER_ROLE, defaultAdmin);
        _grantRole(PAUSER_ROLE, defaultAdmin);
    }

    // --- Views ---
    function booking(uint256 tokenId) external view returns (BookingData memory) {
        _requireOwned(tokenId);
        return _booking[tokenId];
    }

    /// @notice ERC-5192: returns true if token is non-transferable (locked).
    function locked(uint256 tokenId) external view override returns (bool) {
        _requireOwned(tokenId);
        return !_booking[tokenId].transferable;
    }

    // --- Admin / ops ---
    function pause() external onlyRole(PAUSER_ROLE) { _pause(); }
    function unpause() external onlyRole(PAUSER_ROLE) { _unpause(); }

    function setBaseURI(string calldata baseURI_) external onlyRole(MANAGER_ROLE) {
        _baseTokenURI = baseURI_;
        // If your JSON metadata effectively changed location, emitting BatchMetadataUpdate is reasonable.
        // If only tokenURI changed but JSON didn't, ERC-4906 recommends NOT emitting.
        emit BatchMetadataUpdate(1, _nextId - 1);
    }

    function setStatus(uint256 tokenId, Status newStatus) external onlyRole(MANAGER_ROLE) {
        _requireOwned(tokenId);
        _booking[tokenId].status = newStatus;
        emit MetadataUpdate(tokenId);
    }

    function setMetadataHash(uint256 tokenId, bytes32 newHash) external onlyRole(MANAGER_ROLE) {
        _requireOwned(tokenId);
        _booking[tokenId].metadataHash = newHash;
        emit MetadataUpdate(tokenId);
    }

    /// @notice Lock/unlock transferability (ERC-5192 events + ERC-4906 metadata update)
    function setTransferable(uint256 tokenId, bool transferable) external onlyRole(MANAGER_ROLE) {
        _requireOwned(tokenId);

        bool current = _booking[tokenId].transferable;
        if (current == transferable) return;

        _booking[tokenId].transferable = transferable;
        if (transferable) emit Unlocked(tokenId);
        else emit Locked(tokenId);

        emit MetadataUpdate(tokenId);
    }

    // --- Minting ---
    function mint(address to, BookingInput calldata input)
        external
        onlyRole(MINTER_ROLE)
        returns (uint256 tokenId)
    {
        tokenId = _mintOne(to, input);
    }

    function mintBatch(address to, BookingInput[] calldata inputs)
        external
        onlyRole(MINTER_ROLE)
        returns (uint256[] memory tokenIds)
    {
        uint256 n = inputs.length;
        tokenIds = new uint256[](n);
        for (uint256 i = 0; i < n; i++) {
            tokenIds[i] = _mintOne(to, inputs[i]);
        }
    }

    function _mintOne(address to, BookingInput calldata input) internal returns (uint256 tokenId) {
        tokenId = _nextId++;

        _booking[tokenId] = BookingData({
            serviceType: input.serviceType,
            status: Status.PENDING,
            start: input.start,
            end: input.end,
            units: input.units,
            provider: input.provider,
            offchainRef: input.offchainRef,
            metadataHash: input.metadataHash,
            transferable: input.transferable
        });

        _safeMint(to, tokenId);

        // ERC-5192 requires emitting Locked/Unlocked at mint time depending on status.
        if (input.transferable) emit Unlocked(tokenId);
        else emit Locked(tokenId);
    }

    // --- ERC-721 hooks / restrictions ---
    /// @dev In OZ v5, transfer/mint/burn go through _update.
    function _update(address to, uint256 tokenId, address auth)
        internal
        override(ERC721Upgradeable, ERC721PausableUpgradeable)
        returns (address from)
    {
        from = _ownerOf(tokenId);

        // If this is a transfer (from != 0 and to != 0), enforce lock.
        if (from != address(0) && to != address(0)) {
            if (!_booking[tokenId].transferable) revert TransferLocked(tokenId);
        }

        return super._update(to, tokenId, auth);
    }

    function _baseURI() internal view override returns (string memory) {
        return _baseTokenURI;
    }

    function supportsInterface(bytes4 interfaceId)
        public
        view
        override(ERC721Upgradeable, AccessControlDefaultAdminRulesUpgradeable)
        returns (bool)
    {
        return
            interfaceId == _INTERFACE_ID_ERC4906 ||
            interfaceId == type(IERC5192).interfaceId ||
            super.supportsInterface(interfaceId);
    }

    function _authorizeUpgrade(address) internal override onlyRole(DEFAULT_ADMIN_ROLE) {}
}
