// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

interface IWithdrawableMarketplace {
    function withdraw(address token) external;
}

/// @notice Attempts to re-enter withdraw() during ETH receive.
contract ReentrantWithdrawer {
    IWithdrawableMarketplace public immutable marketplace;
    address public tokenToReenter;
    bool public reenter;

    constructor(address marketplace_) {
        marketplace = IWithdrawableMarketplace(marketplace_);
    }

    function setReenter(bool v) external {
        reenter = v;
    }

    function callWithdraw(address token) external {
        tokenToReenter = token;
        marketplace.withdraw(token);
    }

    receive() external payable {
        if (reenter) {
            marketplace.withdraw(tokenToReenter);
        }
    }
}
