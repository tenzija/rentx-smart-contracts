// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {ServiceBookingNFT} from "../ServiceBookingNFT.sol";

contract ServiceBookingNFTV2Mock is ServiceBookingNFT {
    function version() external pure returns (uint256) {
        return 2;
    }
}
