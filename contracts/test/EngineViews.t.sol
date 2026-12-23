// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Vm} from "forge-std/Vm.sol";
import {BaseTest} from "./Base.t.sol";
import {TradingEngine} from "../src/TradingEngine.sol";

/// @dev The engine's read functions for the admin panel, and the off-chain position maths
///      (`_position`, the same as the backend's) matching what the engine really does.
contract EngineViewsTest is BaseTest {
    function test_positionMaths_matchesTheRealSell() public {
        uint256 id = _openLev(alice, XAU, XAU_USD, 500e18, 5);
        _skipHoldTime();
        Pos memory p = _position(id, 4160e18); // gold +4%
        assertEq(p.equityUsd, 599.4e18);
        assertEq(p.payout, 598.8006e18);
        assertEq(p.pnl, 98.8006e18);
        assertEq(p.pnlBps, 1976); // +19.76% on the stake
        assertFalse(p.liquidatable);
        assertEq(_close(alice, id, 4160e18), p.payout); // the engine pays exactly that
    }

    function test_positionMaths_flagsLiquidatable() public {
        uint256 id = _openLev(alice, XAU, XAU_USD, 2000e18, 10);
        assertFalse(_position(id, 3621e18).liquidatable);
        assertTrue(_position(id, 3620e18).liquidatable);
        assertEq(engine.getTrade(id).liquidationUsd, 3620e18);
        assertEq(engine.liquidationPriceFor(XAU_USD, 10), 3620e18);
    }

    function test_getUserTrades_withIds_paginated() public {
        _open(bob, XAU, XAU_USD, 10e18);
        _open(bob, XAG, 50e18, 10e18);
        (uint256[] memory ids, TradingEngine.Trade[] memory trades) = engine.getUserTrades(bob, 0, 10);
        assertEq(ids.length, 2);
        assertEq(trades[1].assetId, bytes32("XAG"));
        (ids, trades) = engine.getUserTrades(bob, 1, 10);
        assertEq(ids.length, 1);
        assertEq(ids[0], 2);
        (ids, trades) = engine.getUserTrades(bob, 5, 10);
        assertEq(ids.length, 0);
        assertEq(trades.length, 0);
    }

    function test_getConfig_includesStats() public {
        uint256 id = _open(alice, XAU, XAU_USD, 1000e18);
        _skipHoldTime();
        _close(alice, id, XAU_USD);
        TradingEngine.Config memory c = engine.getConfig();
        assertEq(c.nextTradeId, 2);
        assertEq(c.stats.tradesOpened, 1);
        assertEq(c.stats.tradesClosed, 1);
        assertEq(c.stats.openTrades, 0);
        assertEq(c.blacklistCount, 0);
    }

    function test_eventsCarryAcfUsdAtTheTime() public {
        uint256 id = _open(alice, XAU, XAU_USD, 1000e18);
        _skipHoldTime();
        acfPrice.setPrice(0.9e8); // ACF/USD at the time of the sale
        (TradingEngine.CloseQuote memory q, bytes memory sig) = _quoteClose(alice, id, XAU_USD);
        TradingEngine.SignedPrice[] memory px = _px(XAU, XAU_USD);
        vm.recordLogs();
        vm.prank(alice);
        uint256 payout = engine.close(q, sig, px, 0);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool found;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != address(engine) || logs[i].topics[0] != TradingEngine.TradeClosed.selector) {
                continue;
            }
            (uint256 lev, uint256 margin, uint256 usd, uint256 acfUsd, uint256 paid,,,) =
                abi.decode(logs[i].data, (uint256, uint256, uint256, uint256, uint256, int256, uint256, uint256));
            assertEq(lev, 1);
            assertEq(margin, 999e18);
            assertEq(usd, XAU_USD);
            assertEq(acfUsd, 0.9e18); // exact historical ACF/USD for this sale
            assertEq(paid, payout);
            found = true;
        }
        assertTrue(found);
    }
}
