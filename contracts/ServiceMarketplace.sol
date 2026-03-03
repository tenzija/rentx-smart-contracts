// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Initializable} from "@openzeppelin/contracts/proxy/utils/Initializable.sol";
import {UUPSUpgradeable} from "@openzeppelin/contracts/proxy/utils/UUPSUpgradeable.sol";
import {AccessControlDefaultAdminRulesUpgradeable} from "@openzeppelin/contracts-upgradeable/access/extensions/AccessControlDefaultAdminRulesUpgradeable.sol";
import {PausableUpgradeable} from "@openzeppelin/contracts-upgradeable/utils/PausableUpgradeable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {EIP712Upgradeable} from "@openzeppelin/contracts-upgradeable/utils/cryptography/EIP712Upgradeable.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Address} from "@openzeppelin/contracts/utils/Address.sol";

import {ServiceBookingNFT} from "./ServiceBookingNFT.sol";

/// @dev Minimal interface for Uniswap Permit2 SignatureTransfer
interface ISignatureTransfer {
    struct TokenPermissions {
        address token;
        uint256 amount;
    }

    struct PermitTransferFrom {
        TokenPermissions permitted;
        uint256 nonce;
        uint256 deadline;
    }

    struct SignatureTransferDetails {
        address to;
        uint256 requestedAmount;
    }

    function permitTransferFrom(
        PermitTransferFrom calldata permit,
        SignatureTransferDetails calldata transferDetails,
        address owner,
        bytes calldata signature
    ) external;
}

/// @title ServiceMarketplace
/// @notice Batch purchase of service bookings, paying in native token or any ERC20 (by signed quote).
contract ServiceMarketplace is
    Initializable,
    AccessControlDefaultAdminRulesUpgradeable,
    PausableUpgradeable,
    ReentrancyGuard,
    EIP712Upgradeable,
    UUPSUpgradeable
{
    using SafeERC20 for IERC20;
    using Address for address payable;

    // --- Roles ---
    bytes32 public constant OPERATOR_ROLE = keccak256("OPERATOR_ROLE");
    bytes32 public constant PAUSER_ROLE   = keccak256("PAUSER_ROLE");

    uint96 public constant FEE_DENOMINATOR = 10_000;

    // --- Config ---
    ServiceBookingNFT public bookingNFT;

    address public quoteSigner;     // backend signer that authorizes quotes
    address public feeRecipient;    // protocol treasury
    uint96  public protocolFeeBps;  // e.g., 200 = 2%
    address public permit2;         // optional (0 if disabled)

    // --- Anti-replay ---
    mapping(address => mapping(uint256 => bool)) public nonceUsed;

    // --- Pull payments (safer than pushing funds in loops) ---
    // pending[payee][token] where token=address(0) means native
    mapping(address => mapping(address => uint256)) public pending;

    // --- Quote structs ---
    struct LineItem {
        uint8 serviceType;      // matches ServiceBookingNFT.ServiceType
        uint64 start;
        uint64 end;
        uint32 units;
        address provider;
        uint256 price;          // in paymentToken smallest units
        bytes32 offchainRef;
        bytes32 metadataHash;
        bool transferable;
    }

    struct Quote {
        address payer;          // who pays
        address recipient;      // who receives the NFTs
        address paymentToken;   // address(0)=native, else ERC20
        uint256 totalAmount;
        uint256 nonce;
        uint64  expiresAt;
    }

    bytes32 private constant LINE_ITEM_TYPEHASH =
        keccak256(
            "LineItem(uint8 serviceType,uint64 start,uint64 end,uint32 units,address provider,uint256 price,bytes32 offchainRef,bytes32 metadataHash,bool transferable)"
        );

    bytes32 private constant QUOTE_TYPEHASH =
        keccak256(
            "Quote(address payer,address recipient,address paymentToken,uint256 totalAmount,uint256 nonce,uint64 expiresAt,bytes32 itemsHash)"
        );

    event QuoteSignerUpdated(address indexed newSigner);
    event FeeRecipientUpdated(address indexed newRecipient);
    event ProtocolFeeUpdated(uint96 newFeeBps);
    event Permit2Updated(address indexed newPermit2);

    event Purchased(
        bytes32 indexed quoteDigest,
        address indexed payer,
        address indexed recipient,
        address paymentToken,
        uint256 totalAmount,
        uint256 itemCount
    );

    event Withdrawal(address indexed payee, address indexed token, uint256 amount);

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    function initialize(
        address defaultAdmin,
        uint48 adminDelay,
        ServiceBookingNFT bookingNFT_,
        address quoteSigner_,
        address feeRecipient_,
        uint96 protocolFeeBps_,
        address permit2_
    )
        external
        initializer
    {
        __AccessControlDefaultAdminRules_init(adminDelay, defaultAdmin);
        __Pausable_init();
        __EIP712_init("ServiceMarketplace", "1");

        require(address(bookingNFT_) != address(0), "bookingNFT=0");
        require(quoteSigner_ != address(0), "quoteSigner=0");
        require(feeRecipient_ != address(0), "feeRecipient=0");
        require(protocolFeeBps_ <= FEE_DENOMINATOR, "fee too high");

        bookingNFT = bookingNFT_;
        quoteSigner = quoteSigner_;
        feeRecipient = feeRecipient_;
        protocolFeeBps = protocolFeeBps_;
        permit2 = permit2_;

        _grantRole(OPERATOR_ROLE, defaultAdmin);
        _grantRole(PAUSER_ROLE, defaultAdmin);
    }

    // --- Admin controls ---
    function pause() external onlyRole(PAUSER_ROLE) { _pause(); }
    function unpause() external onlyRole(PAUSER_ROLE) { _unpause(); }

    function setQuoteSigner(address newSigner) external onlyRole(OPERATOR_ROLE) {
        require(newSigner != address(0), "signer=0");
        quoteSigner = newSigner;
        emit QuoteSignerUpdated(newSigner);
    }

    function setFeeRecipient(address newRecipient) external onlyRole(OPERATOR_ROLE) {
        require(newRecipient != address(0), "recipient=0");
        feeRecipient = newRecipient;
        emit FeeRecipientUpdated(newRecipient);
    }

    function setProtocolFeeBps(uint96 newFeeBps) external onlyRole(OPERATOR_ROLE) {
        require(newFeeBps <= FEE_DENOMINATOR, "fee too high");
        protocolFeeBps = newFeeBps;
        emit ProtocolFeeUpdated(newFeeBps);
    }

    function setPermit2(address newPermit2) external onlyRole(OPERATOR_ROLE) {
        permit2 = newPermit2;
        emit Permit2Updated(newPermit2);
    }

    // --- Core purchase (standard ERC20 approval flow OR native) ---
    function purchase(
        Quote calldata q,
        LineItem[] calldata items,
        bytes calldata quoteSignature
    )
        external
        payable
        nonReentrant
        whenNotPaused
        returns (uint256[] memory tokenIds)
    {
        bytes32 digest = _validateQuoteAndMarkUsed(q, items, quoteSignature);

        // Collect payment
        _collectPayment(q.payer, q.paymentToken, q.totalAmount);

        tokenIds = _accountAndMint(q, items);

        emit Purchased(digest, q.payer, q.recipient, q.paymentToken, q.totalAmount, items.length);
    }

    // --- Core purchase (Permit2 signature-based transfer) ---
    function purchaseWithPermit2(
        Quote calldata q,
        LineItem[] calldata items,
        bytes calldata quoteSignature,
        ISignatureTransfer.PermitTransferFrom calldata permit,
        bytes calldata permit2Signature
    )
        external
        payable
        nonReentrant
        whenNotPaused
        returns (uint256[] memory tokenIds)
    {
        require(permit2 != address(0), "permit2 disabled");
        require(q.paymentToken != address(0), "native not supported with permit2");
        require(permit.permitted.token == q.paymentToken, "permit token mismatch");
        require(permit.permitted.amount >= q.totalAmount, "permit amount too low");

        bytes32 digest = _validateQuoteAndMarkUsed(q, items, quoteSignature);

        // Permit2 transfer from payer to this contract
        ISignatureTransfer(permit2).permitTransferFrom(
            permit,
            ISignatureTransfer.SignatureTransferDetails({
                to: address(this),
                requestedAmount: q.totalAmount
            }),
            q.payer,
            permit2Signature
        );

        tokenIds = _accountAndMint(q, items);

        emit Purchased(digest, q.payer, q.recipient, q.paymentToken, q.totalAmount, items.length);
    }

    // --- Withdraw pattern ---
    function withdraw(address token) external nonReentrant {
        uint256 amount = pending[msg.sender][token];
        require(amount != 0, "nothing to withdraw");

        pending[msg.sender][token] = 0;

        if (token == address(0)) {
            payable(msg.sender).sendValue(amount);
        } else {
            IERC20(token).safeTransfer(msg.sender, amount);
        }

        emit Withdrawal(msg.sender, token, amount);
    }

    // --- Internal helpers ---
    function _validateQuoteAndMarkUsed(
        Quote calldata q,
        LineItem[] calldata items,
        bytes calldata quoteSignature
    )
        internal
        returns (bytes32 digest)
    {
        require(block.timestamp <= q.expiresAt, "quote expired");
        require(!nonceUsed[q.payer][q.nonce], "nonce used");
        require(q.recipient != address(0), "recipient=0");

        bytes32 itemsHash = _hashItems(items);

        bytes32 structHash = keccak256(
            abi.encode(
                QUOTE_TYPEHASH,
                q.payer,
                q.recipient,
                q.paymentToken,
                q.totalAmount,
                q.nonce,
                q.expiresAt,
                itemsHash
            )
        );

        digest = _hashTypedDataV4(structHash);

        // SignatureChecker supports EOA signatures and ERC-1271 contract signatures.
        require(
            SignatureChecker.isValidSignatureNow(quoteSigner, digest, quoteSignature),
            "invalid quote sig"
        );

        nonceUsed[q.payer][q.nonce] = true;
    }

    function _collectPayment(address payer, address token, uint256 amount) internal {
        if (token == address(0)) {
            // Native token payment: payer must be msg.sender in practice (they are supplying msg.value).
            require(payer == msg.sender, "native payer must be caller");
            require(msg.value == amount, "bad msg.value");
            return;
        }

        require(msg.value == 0, "no msg.value with ERC20");

        // Reject fee-on-transfer tokens by measuring actual received.
        uint256 beforeBal = IERC20(token).balanceOf(address(this));
        IERC20(token).safeTransferFrom(payer, address(this), amount);
        uint256 afterBal = IERC20(token).balanceOf(address(this));
        require(afterBal - beforeBal == amount, "fee-on-transfer not supported");
    }

    function _accountAndMint(
        Quote calldata q,
        LineItem[] calldata items
    )
        internal
        returns (uint256[] memory tokenIds)
    {
        // Validate totals and create payouts + mints
        uint256 computedTotal = 0;
        tokenIds = new uint256[](items.length);

        for (uint256 i = 0; i < items.length; i++) {
            LineItem calldata it = items[i];
            require(it.provider != address(0), "provider=0");

            computedTotal += it.price;

            uint256 fee = (it.price * protocolFeeBps) / FEE_DENOMINATOR;
            uint256 providerAmount = it.price - fee;

            pending[feeRecipient][q.paymentToken] += fee;
            pending[it.provider][q.paymentToken] += providerAmount;

            ServiceBookingNFT.BookingInput memory input = ServiceBookingNFT.BookingInput({
                serviceType: ServiceBookingNFT.ServiceType(it.serviceType),
                start: it.start,
                end: it.end,
                units: it.units,
                provider: it.provider,
                offchainRef: it.offchainRef,
                metadataHash: it.metadataHash,
                transferable: it.transferable
            });

            tokenIds[i] = bookingNFT.mint(q.recipient, input);
        }

        require(computedTotal == q.totalAmount, "bad total");
    }

    function _hashItems(LineItem[] calldata items) internal pure returns (bytes32) {
        bytes32[] memory hashes = new bytes32[](items.length);
        for (uint256 i = 0; i < items.length; i++) {
            hashes[i] = keccak256(
                abi.encode(
                    LINE_ITEM_TYPEHASH,
                    items[i].serviceType,
                    items[i].start,
                    items[i].end,
                    items[i].units,
                    items[i].provider,
                    items[i].price,
                    items[i].offchainRef,
                    items[i].metadataHash,
                    items[i].transferable
                )
            );
        }
        return keccak256(abi.encodePacked(hashes));
    }

    function _authorizeUpgrade(address) internal override onlyRole(DEFAULT_ADMIN_ROLE) {}
}
