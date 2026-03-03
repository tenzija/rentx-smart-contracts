// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {ServiceMarketplace} from "../ServiceMarketplace.sol";

contract ServiceMarketplaceV2Mock is ServiceMarketplace {
    function version() external pure returns (uint256) {
        return 2;
    }
}
