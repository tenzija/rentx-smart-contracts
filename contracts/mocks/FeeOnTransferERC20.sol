// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @notice ERC20 that burns 1% on every transfer (fee-on-transfer token)
contract FeeOnTransferERC20 is ERC20 {
    constructor(string memory name_, string memory symbol_) ERC20(name_, symbol_) {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function _update(address from, address to, uint256 value) internal override {
        // Normal mint/burn
        if (from == address(0) || to == address(0)) {
            super._update(from, to, value);
            return;
        }

        uint256 fee = value / 100; // 1%
        uint256 rest = value - fee;

        super._update(from, to, rest);

        // Burn the fee
        if (fee > 0) {
            super._update(from, address(0), fee);
        }
    }
}
