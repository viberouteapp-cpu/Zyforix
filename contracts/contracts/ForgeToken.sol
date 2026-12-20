// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @title $FORGE — fixed-supply ERC-20 for Zyforix.
/// @notice The whole 100,000,000 supply is minted once to `treasury` at deploy.
///         There is no mint function, so supply can never grow.
contract ForgeToken is ERC20 {
    uint256 public constant TOTAL_SUPPLY = 100_000_000 ether;

    constructor(address treasury) ERC20("Forge", "FORGE") {
        require(treasury != address(0), "treasury=0");
        _mint(treasury, TOTAL_SUPPLY);
    }
}
