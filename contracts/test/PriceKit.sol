// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {TradingEngine} from "../src/TradingEngine.sol";

/// @dev Three test price signers (sorted by address) and helpers to build signed price reports.
abstract contract PriceKit is Test {
    address[3] internal signerAddrs;
    uint256[3] internal signerPks;

    function _initSigners() internal {
        for (uint256 i; i < 3; ++i) {
            (signerAddrs[i], signerPks[i]) = makeAddrAndKey(string(abi.encodePacked("price-signer-", vm.toString(i))));
        }
        // sort ascending by address
        for (uint256 i; i < 3; ++i) {
            for (uint256 j = i + 1; j < 3; ++j) {
                if (signerAddrs[j] < signerAddrs[i]) {
                    (signerAddrs[i], signerAddrs[j]) = (signerAddrs[j], signerAddrs[i]);
                    (signerPks[i], signerPks[j]) = (signerPks[j], signerPks[i]);
                }
            }
        }
    }

    function _signerList() internal view returns (address[] memory list) {
        list = new address[](3);
        for (uint256 i; i < 3; ++i) list[i] = signerAddrs[i];
    }

    function _report(TradingEngine e, uint256 pk, bytes32 asset, uint256 usd, uint256 at)
        internal
        view
        returns (TradingEngine.SignedPrice memory)
    {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, _digest(e, asset, usd, at));
        return TradingEngine.SignedPrice(usd, at, abi.encodePacked(r, s, v));
    }

    /// @dev EIP-712 digest computed locally (no call into the engine, so it never consumes a vm.prank).
    function _digest(TradingEngine e, bytes32 asset, uint256 usd, uint256 at) internal view returns (bytes32) {
        bytes32 domain = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("ACF Trading"),
                keccak256("1"),
                block.chainid,
                address(e)
            )
        );
        bytes32 structHash = keccak256(
            abi.encode(keccak256("PriceReport(bytes32 assetId,uint256 usdPrice,uint256 observedAt)"), asset, usd, at)
        );
        return keccak256(abi.encodePacked("\x19\x01", domain, structHash));
    }

    /// @dev Two agreeing reports (signers 0 and 1) at `usd`, observed now.
    function _pxOf(TradingEngine e, bytes32 asset, uint256 usd)
        internal
        view
        returns (TradingEngine.SignedPrice[] memory px)
    {
        px = new TradingEngine.SignedPrice[](2);
        uint256 at = vm.getBlockTimestamp();
        px[0] = _report(e, signerPks[0], asset, usd, at);
        px[1] = _report(e, signerPks[1], asset, usd, at);
    }
}
