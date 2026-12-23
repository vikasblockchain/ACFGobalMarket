// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Vm} from "forge-std/Vm.sol";
import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {BaseTest} from "./Base.t.sol";
import {Treasury} from "../src/Treasury.sol";
import {TradingEngine} from "../src/TradingEngine.sol";

/// @dev Everything an admin dashboard reads from the contracts: one-call config, asset and
///      blacklist lists, running totals, all-trades paging, role members, Treasury totals.
contract DashboardTest is BaseTest {
    function _statsOf() internal view returns (TradingEngine.Stats memory s) {
        (
            s.openTrades,
            s.tradesOpened,
            s.tradesClosed,
            s.tradesLiquidated,
            s.tradesRefunded,
            s.volume,
            s.feesCollected,
            s.paidOut,
            s.liquidatedStake
        ) = engine.stats();
    }

    function test_getConfig_everySettingInOneCall() public {
        address[] memory three = _signerList();
        vm.prank(admin);
        engine.setPriceSigners(three, 2);
        TradingEngine.Config memory c = engine.getConfig();
        assertEq(c.version, "1.0.0");
        assertEq(c.acf, address(acf));
        assertEq(c.treasury, address(treasury));
        assertFalse(c.paused);
        assertEq(c.params.openFeeBps, 10);
        assertEq(c.params.minHoldTime, 60);
        assertEq(c.leverage.highLeverageFrom, 1000e18);
        assertEq(c.leverage.lowLeverage, 5);
        assertEq(c.leverage.highLeverage, 10);
        assertEq(c.leverage.liquidationLossBps, 9500);
        assertEq(c.oracle.threshold, 2);
        assertEq(c.oracle.maxReportAge, 60);
        assertEq(c.oracle.maxSpreadBps, 25);
        assertEq(c.oracle.maxLiquidationReportAge, 15);
        assertEq(c.acfPriceSource.source, address(acfPrice));
        assertEq(c.minAcfUsdPrice, 0.01e18);
        assertEq(c.maxAcfUsdPrice, 1000e18);
        assertEq(c.acfUsdPrice, 1e18);
        assertEq(c.quoteSigners[0], quoteSigner);
        assertEq(c.quoteSigners[1], quoteSigner2);
        assertEq(c.liquidators[0], liquidator);
        assertEq(c.liquidators[1], liquidator2);
        assertEq(c.priceSigners.length, 3);
        assertEq(c.assetCount, 2); // XAU, XAG listed in setUp
        assertEq(c.nextTradeId, 1);
    }

    function test_getConfig_stillWorksWhenAcfPriceIsBroken() public {
        acfPrice.setPrice(0); // out of bounds: trading stops, but the dashboard must still load
        TradingEngine.Config memory c = engine.getConfig();
        assertEq(c.acfUsdPrice, 0);
        assertEq(c.treasury, address(treasury));
    }

    function test_getAssets_listsListedAndDelisted() public {
        _open(alice, XAU, XAU_USD, 1000e18);
        vm.prank(admin);
        engine.setAssetTradable(_ids(XAG), false);
        (bytes32[] memory ids, bool[] memory tradable, uint256[] memory oi) = engine.getAssets();
        assertEq(ids.length, 2);
        assertEq(ids[0], XAU);
        assertTrue(tradable[0]);
        assertEq(oi[0], 1000e18);
        assertEq(ids[1], XAG);
        assertFalse(tradable[1]); // delisted assets stay in the list
    }

    function test_getBlacklist_addAndRemove() public {
        address[] memory two = new address[](2);
        (two[0], two[1]) = (alice, bob);
        vm.prank(admin);
        engine.setBlacklisted(two, true);
        assertEq(engine.blacklistCount(), 2);
        address[] memory page = engine.getBlacklist(0, 10);
        assertEq(page.length, 2);
        assertEq(engine.getBlacklist(1, 10).length, 1);

        address[] memory one = new address[](1);
        one[0] = alice;
        vm.prank(admin);
        engine.setBlacklisted(one, false);
        assertEq(engine.blacklistCount(), 1);
        assertEq(engine.getBlacklist(0, 10)[0], bob);
    }

    function test_stats_trackEveryOutcome() public {
        uint256 a = _open(alice, XAU, XAU_USD, 1000e18); // will be sold
        uint256 b = _openLev(bob, XAU, XAU_USD, 2000e18, 10); // will be liquidated
        uint256 c = _open(alice, XAU, XAU_USD, 500e18); // will be refunded
        TradingEngine.Stats memory s = _statsOf();
        assertEq(s.openTrades, 3);
        assertEq(s.tradesOpened, 3);
        assertEq(s.volume, 3500e18);
        assertEq(s.feesCollected, 3.5e18); // 0.1% of 3,500

        _skipHoldTime();
        uint256 payout = _close(alice, a, XAU_USD);
        uint256[] memory ids = new uint256[](1);
        ids[0] = b;
        TradingEngine.SignedPrice[] memory px = _px(XAU, 3000e18);
        vm.prank(liquidator);
        engine.liquidate(XAU, ids, px);
        vm.prank(admin);
        (, uint256 refund) = engine.adminRefund(_tradeIds(c));

        s = _statsOf();
        assertEq(s.openTrades, 0);
        assertEq(s.tradesClosed, 1);
        assertEq(s.tradesLiquidated, 1);
        assertEq(s.tradesRefunded, 1);
        assertEq(s.paidOut, payout + refund);
        assertEq(s.liquidatedStake, 2000e18);
        assertEq(s.feesCollected, 3.5e18 + 0.999e18); // + the close fee on alice's sale (0.1% of 999)
        assertEq(treasury.totalPaid(), payout + refund); // the two contracts agree
    }

    function test_getTrades_pagesThroughAllTrades() public {
        for (uint256 i; i < 5; ++i) {
            _open(i % 2 == 0 ? alice : bob, XAU, XAU_USD, 10e18);
        }
        TradingEngine.Trade[] memory page = engine.getTrades(2, 2);
        assertEq(page.length, 2);
        assertEq(page[0].owner, bob); // trade 2
        assertEq(page[1].owner, alice); // trade 3
        assertEq(engine.getTrades(5, 10).length, 1); // stops at the last trade
        assertEq(engine.getTrades(6, 10).length, 0);
        assertEq(engine.getTrades(0, 100).length, 5); // 0 means "from the first"
    }

    function test_roles_canBeListed() public {
        address guardian = makeAddr("guardian");
        bytes32 g = engine.GUARDIAN_ROLE();
        vm.prank(admin);
        engine.grantRole(g, guardian);
        bytes32 adminRole = engine.DEFAULT_ADMIN_ROLE();
        assertEq(engine.getRoleMemberCount(adminRole), 1);
        assertEq(engine.getRoleMember(adminRole, 0), admin);
        assertEq(engine.getRoleMemberCount(g), 2); // admin + guardian
        assertEq(engine.getRoleMembers(g)[1], guardian);
        assertEq(treasury.getRoleMemberCount(treasury.ENGINE_ROLE()), 1);
        assertEq(treasury.getRoleMember(treasury.ENGINE_ROLE(), 0), address(engine));
    }

    function test_treasuryTotals() public {
        assertEq(treasury.totalFunded(), TREASURY_FUND);
        vm.prank(admin);
        treasury.withdraw(admin, 1000e18);
        assertEq(treasury.totalWithdrawn(), 1000e18);
    }

    function test_constructor_logsInitialSettings() public {
        vm.recordLogs();
        TradingEngine e = _newEngine(treasury);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool treasuryLogged;
        bool quoteKeysLogged;
        bool liquidatorsLogged;
        bool leverageLogged;
        for (uint256 i; i < logs.length; ++i) {
            bytes32 t0 = logs[i].topics[0];
            if (t0 == TradingEngine.TreasuryChanged.selector) treasuryLogged = true;
            if (t0 == TradingEngine.QuoteSignerUpdated.selector) quoteKeysLogged = true;
            if (t0 == TradingEngine.LiquidatorUpdated.selector) liquidatorsLogged = true;
            if (t0 == TradingEngine.LeverageParamsSet.selector) leverageLogged = true;
        }
        assertTrue(treasuryLogged && quoteKeysLogged && liquidatorsLogged && leverageLogged);
        assertEq(address(e.treasury()), address(treasury));
    }

    // ───────────── event details for monitoring ─────────────

    function test_events_engineDeployed() public {
        vm.expectEmit(true, true, false, true);
        emit TradingEngine.EngineDeployed(address(acf), address(treasury), "1.0.0");
        _newEngine(treasury);
    }

    function test_events_keyChangesIndexedByAddress() public {
        address newKey = makeAddr("new-key");
        address newBot = makeAddr("new-bot");
        vm.expectEmit(true, true, true, true);
        emit TradingEngine.QuoteSignerUpdated(1, quoteSigner2, newKey);
        vm.prank(admin);
        engine.setQuoteSigner(1, newKey);
        vm.expectEmit(true, true, true, true);
        emit TradingEngine.LiquidatorUpdated(0, liquidator, newBot);
        vm.prank(admin);
        engine.setLiquidator(0, newBot);
    }

    function test_events_onePerPriceSigner_addedAndRemoved() public {
        // setUp registered signers 0,1,2; replace signer 0 with a new one
        address[] memory next = new address[](3);
        (next[0],) = makeAddrAndKey("replacement-signer");
        next[1] = signerAddrs[1];
        next[2] = signerAddrs[2];
        vm.recordLogs();
        vm.prank(admin);
        engine.setPriceSigners(next, 2);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes32 t = TradingEngine.PriceSignerUpdated.selector;
        uint256 removed;
        uint256 added;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] != t) continue;
            bool active = abi.decode(logs[i].data, (bool));
            address who = address(uint160(uint256(logs[i].topics[1])));
            if (!active) {
                assertEq(who, signerAddrs[0]); // only the replaced signer is reported removed
                ++removed;
            } else {
                ++added;
            }
        }
        assertEq(removed, 1);
        assertEq(added, 3);
    }

    // ───────────── Treasury money in and out ─────────────

    function test_treasury_everyMovementHasAnEvent() public {
        // in: stake from a buy
        vm.expectEmit(true, true, true, true, address(treasury));
        emit Treasury.StakeReceived(1, alice, bytes32("XAU"), 1000e18); // trade #1, who, which asset, how much
        uint256 id = _open(alice, XAU, XAU_USD, 1000e18);
        assertEq(treasury.totalStakesReceived(), 1000e18);

        // out: payout on a sell
        _skipHoldTime();
        vm.expectEmit(true, true, true, true, address(treasury));
        emit Treasury.Paid(id, alice, bytes32("XAU"), 998.001e18, 1); // kind 1 = sell
        _close(alice, id, XAU_USD);

        // in: admin funding / out: admin withdrawal
        acf.mint(admin, 500e18);
        vm.startPrank(admin);
        acf.approve(address(treasury), 500e18);
        vm.expectEmit(true, false, false, true, address(treasury));
        emit Treasury.Funded(admin, 500e18);
        treasury.fund(500e18);
        vm.expectEmit(true, false, false, true, address(treasury));
        emit Treasury.Withdrawn(bob, 200e18);
        treasury.withdraw(bob, 200e18);
        vm.stopPrank();

        // the books balance exactly
        assertEq(
            treasury.balance(),
            treasury.totalFunded() + treasury.totalStakesReceived() - treasury.totalPaid() - treasury.totalWithdrawn()
        );
    }

    function test_treasury_onlyEngineCanRecordStakes() public {
        bytes32 role = treasury.ENGINE_ROLE();
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, alice, role));
        treasury.recordStake(1, alice, XAU, 1e18);
    }
}
