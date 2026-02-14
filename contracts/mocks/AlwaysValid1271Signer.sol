// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {IERC1271} from "@openzeppelin/contracts/interfaces/IERC1271.sol";

/// @notice EIP-1271 signer that always returns "valid signature".
contract AlwaysValid1271Signer is IERC1271 {
    bytes4 internal constant MAGICVALUE = 0x1626ba7e;

    function isValidSignature(bytes32, bytes calldata) external pure override returns (bytes4) {
        return MAGICVALUE;
    }
}
