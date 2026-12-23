// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @notice Test/testnet stand-in for the real ACF token. Never on Polygon mainnet.
///         On the local chain (31337) anyone may mint: it is the app's "+ Test ACF" faucet.
///         On any public testnet only the deployer may mint, so strangers can't print stake tokens.
contract MockACF is ERC20 {
    address public immutable owner;

    error NotOwner(address caller);

    constructor() ERC20("ACF Test", "ACF") {
        owner = msg.sender;
    }

    function mint(address to, uint256 amount) external {
        require(block.chainid != 137, "MockACF not allowed on Polygon mainnet");
        if (block.chainid != 31337 && msg.sender != owner) revert NotOwner(msg.sender);
        _mint(to, amount);
    }
}
