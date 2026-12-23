// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @notice Test stand-in for the ACF/USD price contract. Like the real one on Polygon
///         (0x5bE7…bD03, `priceE18()`), it returns the USD value of one ACF with 18 decimals.
///         `getPrice()` returns the same price with 8 decimals, for tests of other formats.
///         Testnet / local only. Only its owner can change the price: on a public testnet anyone
///         else could otherwise move ACF/USD between a buy and a sell and drain the Treasury.
contract MockAcfPriceSource {
    uint256 public price = 1e8; // $1.00000000, 8 decimals
    address public owner;

    event OwnerChanged(address indexed previousOwner, address indexed newOwner);
    event PriceSet(uint256 price);

    error NotOwner(address caller);
    error ZeroOwner();

    constructor() {
        owner = msg.sender;
        emit OwnerChanged(address(0), msg.sender);
    }

    function priceE18() external view returns (uint256) {
        return price * 1e10;
    }

    function getPrice() external view returns (uint256) {
        return price;
    }

    function setPrice(uint256 p) external {
        require(block.chainid != 137, "mock not allowed on Polygon mainnet");
        if (msg.sender != owner) revert NotOwner(msg.sender);
        price = p;
        emit PriceSet(p);
    }

    function transferOwnership(address newOwner) external {
        if (msg.sender != owner) revert NotOwner(msg.sender);
        if (newOwner == address(0)) revert ZeroOwner(); // would freeze the price for good
        emit OwnerChanged(owner, newOwner);
        owner = newOwner;
    }
}
