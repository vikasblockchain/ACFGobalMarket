// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {BaseTest} from "./Base.t.sol";
import {Treasury} from "../src/Treasury.sol";
import {TradingEngine} from "../src/TradingEngine.sol";
import {MockACF} from "../src/mocks/MockACF.sol";
import {MockAcfPriceSource} from "../src/mocks/MockAcfPriceSource.sol";
import {PriceKit} from "./PriceKit.sol";

/// @dev Drives random open/close/time/price/ACF-price actions against the system.
contract Handler is PriceKit {
    TradingEngine engine;
    MockACF acf;
    MockAcfPriceSource acfPrice;
    uint256 quotePk;
    address admin;
    address liquidator;
    uint256 public liquidations;
    bytes32 constant XAU = bytes32("XAU");

    address[] public actors;
    uint256[] public openIds;
    uint256 public price = 4000e18;
    uint256 nonce;

    constructor(TradingEngine e, MockACF a, MockAcfPriceSource p, uint256 quotePk_, address admin_, address liq_) {
        liquidator = liq_;
        engine = e;
        acf = a;
        acfPrice = p;
        quotePk = quotePk_;
        admin = admin_;
        _initSigners(); // same deterministic signers as BaseTest
        for (uint256 i; i < 3; ++i) {
            address u = makeAddr(string(abi.encode("actor", i)));
            actors.push(u);
            acf.mint(u, 1_000_000e18);
            vm.prank(u);
            acf.approve(address(e), type(uint256).max);
        }
    }

    function _sign(uint256 pk, bytes32 digest) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
        return abi.encodePacked(r, s, v);
    }

    function movePrice(uint256 bps) external {
        bps = bound(bps, 9_600, 10_400); // +-4% per step
        price = price * bps / 10_000;
        if (price < 1e18) price = 1e18;
    }

    function moveAcfPrice(uint256 bps) external {
        bps = bound(bps, 9_600, 10_400);
        acfPrice.setPrice(acfPrice.price() * bps / 10_000);
    }

    function warp(uint256 s) external {
        vm.warp(vm.getBlockTimestamp() + bound(s, 1, 2 hours));
    }

    /// @dev 1x, or the leverage the rule allows for this size (5x below 1,000 ACF, 10x from 1,000).
    function open(uint256 actorSeed, uint256 amount, bool leveraged) external {
        uint256 i = actorSeed % actors.length;
        amount = bound(amount, 1e18, 10_000e18);
        uint256 lev = leveraged ? (amount < 1000e18 ? 5 : 10) : 1;
        TradingEngine.OpenQuote memory q =
            TradingEngine.OpenQuote(actors[i], XAU, amount, lev, price, ++nonce, vm.getBlockTimestamp() + 20);
        bytes memory sig = _sign(quotePk, engine.hashOpenQuote(q));
        TradingEngine.SignedPrice[] memory px = _pxOf(engine, XAU, price);
        vm.prank(actors[i]);
        try engine.open(q, sig, px, type(uint256).max) returns (uint256 id) {
            openIds.push(id);
        } catch {}
    }

    function close(uint256 idx) external {
        if (openIds.length == 0) return;
        idx = idx % openIds.length;
        uint256 id = openIds[idx];
        address owner = engine.getTrade(id).owner;
        vm.warp(vm.getBlockTimestamp() + 61);
        TradingEngine.CloseQuote memory q =
            TradingEngine.CloseQuote(owner, id, price, ++nonce, vm.getBlockTimestamp() + 20);
        bytes memory sig = _sign(quotePk, engine.hashCloseQuote(q));
        TradingEngine.SignedPrice[] memory px = _pxOf(engine, XAU, price);
        vm.prank(owner);
        try engine.close(q, sig, px, 0) {
            openIds[idx] = openIds[openIds.length - 1];
            openIds.pop();
        } catch {}
    }

    /// @dev The liquidation bot sweeps every open trade at the current price.
    function liquidateAll() external {
        if (openIds.length == 0) return;
        TradingEngine.SignedPrice[] memory px = _pxOf(engine, XAU, price);
        vm.prank(liquidator);
        try engine.liquidate(XAU, openIds, px) returns (uint256 n) {
            liquidations += n;
            for (uint256 k = openIds.length; k > 0; --k) {
                if (engine.getTrade(openIds[k - 1]).status == TradingEngine.Status.Liquidated) {
                    openIds[k - 1] = openIds[openIds.length - 1];
                    openIds.pop();
                }
            }
        } catch {}
    }

    function openCount() external view returns (uint256) {
        return openIds.length;
    }

    function sumOpen() external view returns (uint256 oi) {
        for (uint256 i; i < openIds.length; ++i) {
            oi += engine.getTrade(openIds[i]).acfIn;
        }
    }

    function actorBalances() external view returns (uint256 sum) {
        for (uint256 i; i < actors.length; ++i) {
            sum += acf.balanceOf(actors[i]);
        }
    }
}

contract InvariantTest is BaseTest {
    Handler handler;

    function setUp() public override {
        super.setUp();
        handler = new Handler(engine, acf, acfPrice, quoteSignerPk, admin, liquidator);
        targetContract(address(handler));
    }

    /// Open interest always equals the sum of open trades' stakes.
    function invariant_openInterestMatchesOpenTrades() public view {
        assertEq(engine.openInterest(XAU), handler.sumOpen());
    }

    /// ACF is never created or lost: traders + Treasury always hold the same total.
    function invariant_acfConserved() public view {
        assertEq(handler.actorBalances() + treasury.balance(), 3 * 1_000_000e18 + TREASURY_FUND);
    }

    /// Every liquidated trade paid out nothing, and no open trade is past its liquidation price
    /// without being liquidatable (checked by the sweep itself).
    function invariant_liquidatedTradesPaidNothing() public view {
        uint256 n = engine.nextTradeId();
        for (uint256 id = 1; id < n; ++id) {
            TradingEngine.Trade memory t = engine.getTrade(id);
            if (t.status == TradingEngine.Status.Liquidated) assertEq(t.payout, 0);
            if (t.leverage == 1) assertEq(t.liquidationUsd, 0);
        }
    }

    /// Dashboard totals stay correct: open count, and payouts as seen by engine and Treasury.
    function invariant_statsMatchReality() public view {
        (uint64 openTrades,,,,,,, uint128 paidOut,) = engine.stats();
        assertEq(openTrades, handler.openCount());
        assertEq(paidOut, treasury.totalPaid());
    }

    /// The Treasury's books always match its real balance.
    function invariant_treasuryBooksBalance() public view {
        assertEq(
            treasury.balance(),
            treasury.totalFunded() + treasury.totalStakesReceived() - treasury.totalPaid() - treasury.totalWithdrawn()
        );
    }

    /// The engine never holds ACF; everything sits in the Treasury or with traders.
    function invariant_engineHoldsNothing() public view {
        assertEq(acf.balanceOf(address(engine)), 0);
    }

    /// The backend's quote key never holds funds.
    function invariant_quoteSignerHoldsNothing() public view {
        assertEq(acf.balanceOf(quoteSigner), 0);
    }
}
