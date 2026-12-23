// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {PriceKit} from "./PriceKit.sol";
import {Treasury} from "../src/Treasury.sol";
import {TradingEngine} from "../src/TradingEngine.sol";

/// @dev Runs against a copy of Polygon mainnet with the REAL ACF token and the REAL ACF price
///      contract (priceE18). Skipped unless FORK_RPC is set:
///        FORK_RPC=https://polygon.drpc.org forge test --match-contract ForkTest -vv
contract ForkTest is PriceKit {
    IERC20 constant ACF = IERC20(0x6a3DD072badABB085730346D2a5B7142bb5c4A96);
    address constant ACF_PRICE = 0x5bE7C47e255924776c8FEb69D8C7B08c6759bD03;
    bytes32 constant XAU = bytes32("XAU");

    TradingEngine engine;
    Treasury treasury;
    address admin = makeAddr("admin");
    address trader = makeAddr("trader");
    address liquidator = makeAddr("liquidator");
    address quoteSigner;
    uint256 quotePk;
    uint256 nonce;
    bool noFork;

    function setUp() public {
        string memory rpc = vm.envOr("FORK_RPC", string(""));
        if (bytes(rpc).length == 0) {
            noFork = true;
            return;
        }
        vm.createSelectFork(rpc);
        _initSigners();
        (quoteSigner, quotePk) = makeAddrAndKey("quote");

        treasury = new Treasury(admin, ACF);
        engine = new TradingEngine(
            admin,
            ACF,
            treasury,
            [quoteSigner, makeAddr("quote-2")],
            [liquidator, makeAddr("liquidator-2")],
            TradingEngine.AcfPriceSource(ACF_PRICE, bytes4(keccak256("priceE18()")), 18),
            [uint256(0.01e18), 1000e18],
            TradingEngine.Params({openFeeBps: 10, closeFeeBps: 10, minHoldTime: 60}),
            TradingEngine.LeverageParams({
                highLeverageFrom: 1000e18, lowLeverage: 5, highLeverage: 10, liquidationLossBps: 9500
            })
        );
        bytes32[] memory ids = new bytes32[](1);
        ids[0] = XAU;
        vm.startPrank(admin);
        treasury.grantRole(treasury.ENGINE_ROLE(), address(engine));
        engine.setAssetTradable(ids, true);
        engine.setPriceSigners(_signerList(), 2);
        vm.stopPrank();

        // real ACF balances on the fork (the token is a plain OpenZeppelin ERC-20)
        deal(address(ACF), address(treasury), 1_000_000e18);
        deal(address(ACF), trader, 10_000e18);
        vm.prank(trader);
        ACF.approve(address(engine), type(uint256).max);
    }

    function _sig(bytes32 digest) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(quotePk, digest);
        return abi.encodePacked(r, s, v);
    }

    function _open(uint256 acfIn, uint256 lev, uint256 usd) internal returns (uint256) {
        TradingEngine.OpenQuote memory q =
            TradingEngine.OpenQuote(trader, XAU, acfIn, lev, usd, ++nonce, vm.getBlockTimestamp() + 20);
        bytes memory sig = _sig(engine.hashOpenQuote(q));
        TradingEngine.SignedPrice[] memory px = _pxOf(engine, XAU, usd);
        vm.prank(trader);
        return engine.open(q, sig, px, type(uint256).max);
    }

    function test_fork_realAcfPriceAndToken() public {
        if (noFork) return;
        uint256 p = engine.acfUsdPrice();
        emit log_named_decimal_uint("ACF/USD from priceE18()", p, 18);
        assertGt(p, 0.01e18);
        assertLt(p, 1000e18);
    }

    function test_fork_1xBuyAndSell_withRealAcf() public {
        if (noFork) return;
        uint256 before = ACF.balanceOf(trader);
        uint256 id = _open(1000e18, 1, 4000e18);
        assertEq(ACF.balanceOf(address(treasury)), 1_001_000e18); // stake really moved
        vm.warp(vm.getBlockTimestamp() + 61);

        TradingEngine.CloseQuote memory q = TradingEngine.CloseQuote(trader, id, 4000e18, ++nonce, vm.getBlockTimestamp() + 20);
        bytes memory sig = _sig(engine.hashCloseQuote(q));
        TradingEngine.SignedPrice[] memory px = _pxOf(engine, XAU, 4000e18);
        vm.prank(trader);
        uint256 payout = engine.close(q, sig, px, 0);
        assertEq(ACF.balanceOf(trader), before - 1000e18 + payout); // real ACF paid back
        emit log_named_decimal_uint("1x payout (flat price, after fees)", payout, 18);
    }

    function test_fork_10x_liquidation_withRealAcfPrice() public {
        if (noFork) return;
        uint256 id = _open(2000e18, 10, 4000e18);
        TradingEngine.Trade memory t = engine.getTrade(id);
        emit log_named_decimal_uint("liquidation price (ACF)", t.liquidationUsd, 18);
        uint256[] memory ids = new uint256[](1);
        ids[0] = id;
        uint256 crash = 3500e18; // gold -12.5%
        TradingEngine.SignedPrice[] memory px = _pxOf(engine, XAU, crash);
        uint256 treasuryBefore = ACF.balanceOf(address(treasury));
        vm.prank(liquidator);
        assertEq(engine.liquidate(XAU, ids, px), 1);
        assertEq(ACF.balanceOf(address(treasury)), treasuryBefore); // stake stays in the Treasury
    }
}
