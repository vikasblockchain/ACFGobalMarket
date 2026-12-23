// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {BaseTest} from "./Base.t.sol";
import {Treasury} from "../src/Treasury.sol";
import {TradingEngine} from "../src/TradingEngine.sol";

/// @dev Leverage (1x; 5x below 1,000 ACF; 10x from 1,000 ACF) and liquidation at a 95% loss.
///      Gold at $4,000, ACF = $1, fees 0.1%.
contract LeverageTest is BaseTest {
    function _expectOpenRevert(address u, uint256 acfIn, uint256 lev, bytes memory err) internal {
        (TradingEngine.OpenQuote memory q, bytes memory sig) = _quoteOpenLev(u, XAU, acfIn, lev, XAU_USD);
        TradingEngine.SignedPrice[] memory px = _px(XAU, XAU_USD);
        vm.prank(u);
        vm.expectRevert(err);
        engine.open(q, sig, px, type(uint256).max);
    }

    function _liquidate(address caller, uint256[] memory ids, uint256 usd) internal returns (uint256) {
        TradingEngine.SignedPrice[] memory px = _px(XAU, usd);
        vm.prank(caller);
        return engine.liquidate(XAU, ids, px);
    }

    function _one(uint256 id) internal pure returns (uint256[] memory l) {
        l = new uint256[](1);
        l[0] = id;
    }

    // ═════════════════════════════ the leverage rule ═════════════════

    function test_rule_1xAlwaysAllowed() public {
        _openLev(alice, XAU, XAU_USD, 10e18, 1);
        _openLev(alice, XAU, XAU_USD, 50_000e18, 1);
    }

    function test_rule_5xBelow1000_10xFrom1000() public {
        uint256 a = _openLev(alice, XAU, XAU_USD, 999.99e18, 5);
        uint256 b = _openLev(alice, XAU, XAU_USD, 1000e18, 10); // exactly 1,000 counts as "above"
        assertEq(engine.getTrade(a).leverage, 5);
        assertEq(engine.getTrade(b).leverage, 10);
    }

    function test_rule_wrongLeverageForSize_rejected() public {
        _expectOpenRevert(
            alice, 500e18, 10, abi.encodeWithSelector(TradingEngine.LeverageNotAllowed.selector, 10, 500e18)
        );
        _expectOpenRevert(
            alice, 1000e18, 5, abi.encodeWithSelector(TradingEngine.LeverageNotAllowed.selector, 5, 1000e18)
        );
        _expectOpenRevert(
            alice, 2000e18, 5, abi.encodeWithSelector(TradingEngine.LeverageNotAllowed.selector, 5, 2000e18)
        );
    }

    function test_rule_otherLeverages_rejected() public {
        _expectOpenRevert(
            alice, 500e18, 2, abi.encodeWithSelector(TradingEngine.LeverageNotAllowed.selector, 2, 500e18)
        );
        _expectOpenRevert(
            alice, 500e18, 0, abi.encodeWithSelector(TradingEngine.LeverageNotAllowed.selector, 0, 500e18)
        );
        _expectOpenRevert(
            alice, 2000e18, 100, abi.encodeWithSelector(TradingEngine.LeverageNotAllowed.selector, 100, 2000e18)
        );
    }

    function test_rule_leverageIsPartOfTheSignedQuote() public {
        (TradingEngine.OpenQuote memory q, bytes memory sig) = _quoteOpenLev(alice, XAU, 2000e18, 1, XAU_USD);
        q.leverage = 10; // the user tries to raise the leverage of a 1x quote
        TradingEngine.SignedPrice[] memory px = _px(XAU, XAU_USD);
        vm.prank(alice);
        vm.expectPartialRevert(TradingEngine.InvalidQuoteSigner.selector);
        engine.open(q, sig, px, type(uint256).max);
    }

    // ═════════════════════════════ opening ═══════════════════════════

    function test_open_5x_recordsMarginUnitsAndLiquidationPrice() public {
        uint256 id = _openLev(alice, XAU, XAU_USD, 500e18, 5);
        TradingEngine.Trade memory t = engine.getTrade(id);
        assertEq(t.acfIn, 500e18);
        assertEq(t.margin, 499.5e18); // 0.1% open fee
        assertEq(t.units, 0.624375e18); // 499.5 x 5 / 4000
        assertEq(t.liquidationUsd, 3240e18); // 4000 x 0.81 (-19%)
        assertEq(treasury.balance(), TREASURY_FUND + 500e18); // only the stake moves
    }

    function test_open_10x_liquidationPrice() public {
        uint256 id = _openLev(alice, XAU, XAU_USD, 2000e18, 10);
        assertEq(engine.getTrade(id).units, 4.995e18); // 1998 x 10 / 4000
        assertEq(engine.getTrade(id).liquidationUsd, 3620e18); // 4000 x 0.905 (-9.5%)
    }

    function test_open_1x_neverLiquidatable() public {
        uint256 id = _openLev(alice, XAU, XAU_USD, 1000e18, 1);
        assertEq(engine.getTrade(id).liquidationUsd, 0);
    }

    function test_open_emitsLeverageAndLiquidationPrice() public {
        (TradingEngine.OpenQuote memory q, bytes memory sig) = _quoteOpenLev(alice, XAU, 2000e18, 10, XAU_USD);
        TradingEngine.SignedPrice[] memory px = _px(XAU, XAU_USD);
        vm.expectEmit(true, true, true, true);
        emit TradingEngine.TradeOpened(
            1, alice, XAU, 2000e18, 10, 4.995e18, 4000e18, 1e18, 2e18, 1998e18, 3620e18, q.nonce
        ); // entry $4000, ACF/USD 1, fee 2, margin $1998, liquidation at $3620
        vm.prank(alice);
        engine.open(q, sig, px, type(uint256).max);
    }

    // ═════════════════════════════ profit and loss ═══════════════════

    function test_close_5x_profitIsFiveTimes() public {
        uint256 id = _openLev(alice, XAU, XAU_USD, 500e18, 5);
        _skipHoldTime();
        // gold +4%: equity 499.5 + 5 x 4% x 499.5 = 599.4, minus 0.1% = 598.8006
        assertEq(_close(alice, id, 4160e18), 598.8006e18);
    }

    function test_close_5x_lossIsFiveTimes() public {
        uint256 id = _openLev(alice, XAU, XAU_USD, 500e18, 5);
        _skipHoldTime();
        // gold -4%: equity 499.5 - 99.9 = 399.6, minus 0.1% = 399.2004
        assertEq(_close(alice, id, 3840e18), 399.2004e18);
    }

    function test_close_10x_profit() public {
        uint256 id = _openLev(alice, XAU, XAU_USD, 2000e18, 10);
        _skipHoldTime();
        // gold +2.5%: equity 1998 + 10 x 2.5% x 1998 = 2497.5, minus 0.1% = 2495.0025
        assertEq(_close(alice, id, 4100e18), 2495.0025e18);
    }

    function test_close_lossNeverExceedsStake() public {
        uint256 id = _openLev(alice, XAU, XAU_USD, 2000e18, 10);
        uint256 before = acf.balanceOf(alice);
        _skipHoldTime();
        assertEq(_close(alice, id, 3000e18), 0); // -25% at 10x: worth less than nothing -> 0, never negative
        assertEq(acf.balanceOf(alice), before); // nothing more taken from the wallet
    }

    function test_close_1xUnchanged() public {
        uint256 id = _openLev(alice, XAU, XAU_USD, 1000e18, 1);
        _skipHoldTime();
        assertEq(_close(alice, id, 4400e18), 1097.8011e18); // same as before leverage existed
    }

    function test_previewClose_matchesClose() public {
        uint256 id = _openLev(alice, XAU, XAU_USD, 2000e18, 10);
        uint256 preview = _position(id, 4100e18).payout;
        _skipHoldTime();
        assertEq(_close(alice, id, 4100e18), preview);
    }

    // ───────────── ACF/USD moves never change a trader's USD result ─────────────

    function test_acfFalls_noGainForTheTrader() public {
        uint256 id = _openLev(alice, XAU, XAU_USD, 500e18, 5); // margin $499.50
        _skipHoldTime();
        acfPrice.setPrice(0.98e8); // ACF -2%, gold flat
        Pos memory p = _position(id, XAU_USD);
        assertEq(p.equityUsd, 499.5e18); // still exactly the margin in USD
        assertEq(p.payout, 509.184183673469387755e18); // more ACF, because each ACF is worth less
        assertApproxEqAbs(p.payoutUsd, 499.0005e18, 1); // = $499.50 minus the 0.1% close fee
        assertEq(_close(alice, id, XAU_USD), p.payout);
    }

    function test_acfRises_noLossAndNoLiquidation() public {
        uint256 id = _openLev(alice, XAU, XAU_USD, 2000e18, 10); // liquidation at $3620 (gold, USD)
        acfPrice.setPrice(1.2e8); // ACF +20%: before this fix every 10x trade was wiped out
        assertFalse(_position(id, XAU_USD).liquidatable);
        assertEq(_liquidate(liquidator, _one(id), XAU_USD), 0); // gold flat: nothing to liquidate
        _skipHoldTime();
        Pos memory p = _position(id, XAU_USD);
        assertEq(p.equityUsd, 1998e18); // the USD result is unchanged
        assertEq(p.payout, 1663.335e18); // $1998 / $1.20 = 1665 ACF, minus the 0.1% close fee
    }

    function test_onlyTheAssetMoves_theResult() public {
        uint256 id = _openLev(alice, XAU, XAU_USD, 2000e18, 10); // margin $1998
        _skipHoldTime();
        acfPrice.setPrice(1.25e8); // ACF +25% ...
        // ... and gold +5%: 10x -> +50% in USD whatever ACF does
        Pos memory p = _position(id, 4200e18);
        assertEq(p.equityUsd, 2997e18); // $1998 x 1.5
        assertEq(p.payout, 2395.2024e18); // $2997 / $1.25 = 2397.6 ACF, minus 0.1% (2.3976)
        assertEq(p.pnlBps, 4970); // +49.70% in USD on the 2,000 stake: 2,994.00 back, after both 0.1% fees
    }

    function test_liquidationFollowsTheAssetInUsdOnly() public {
        uint256 id = _openLev(alice, XAU, XAU_USD, 2000e18, 10);
        acfPrice.setPrice(0.7e8); // ACF -30% does not save the trade either
        assertEq(_liquidate(liquidator, _one(id), 3620e18), 1); // gold -9.5% in USD: liquidated
        assertEq(engine.getTrade(id).exitUsd, 3620e18);
    }

    function test_liquidationWorksEvenIfTheAcfPriceContractFails() public {
        uint256 id = _openLev(alice, XAU, XAU_USD, 2000e18, 10);
        acfPrice.setPrice(0); // ACF price contract broken: trading stops, liquidations don't
        assertEq(_liquidate(liquidator, _one(id), 3000e18), 1);
    }

    // ═════════════════════════════ liquidation ═══════════════════════

    function test_liquidate_atLiquidationPrice_payoutZero_stakeStaysInTreasury() public {
        uint256 id = _openLev(alice, XAU, XAU_USD, 2000e18, 10);
        uint256 treasuryBefore = treasury.balance();
        uint256 aliceBefore = acf.balanceOf(alice);

        vm.expectEmit(true, true, true, true);
        emit TradingEngine.TradeLiquidated(id, alice, XAU, 2000e18, 3620e18, 1e18, liquidator);
        assertEq(_liquidate(liquidator, _one(id), 3620e18), 1); // exactly -9.5%

        TradingEngine.Trade memory t = engine.getTrade(id);
        assertEq(uint8(t.status), uint8(TradingEngine.Status.Liquidated));
        assertEq(t.payout, 0);
        assertEq(t.exitUsd, 3620e18);
        assertEq(treasury.balance(), treasuryBefore); // nothing paid out
        assertEq(acf.balanceOf(alice), aliceBefore);
        assertEq(engine.openInterest(XAU), 0);
    }

    function test_liquidate_aboveLiquidationPrice_skipped() public {
        uint256 id = _openLev(alice, XAU, XAU_USD, 2000e18, 10);
        assertEq(_liquidate(liquidator, _one(id), 3621e18), 0); // -9.475%: not yet
        assertEq(uint8(engine.getTrade(id).status), uint8(TradingEngine.Status.Open));
    }

    function test_liquidate_noHoldTimeNeeded() public {
        uint256 id = _openLev(alice, XAU, XAU_USD, 500e18, 5);
        assertEq(_liquidate(liquidator, _one(id), 3200e18), 1); // straight after opening
    }

    function test_liquidate_batch_skipsWhatDoesNotQualify() public {
        uint256 hitA = _openLev(alice, XAU, XAU_USD, 2000e18, 10); // liq 3620
        uint256 hitB = _openLev(bob, XAU, XAU_USD, 500e18, 5); // liq 3240
        uint256 oneX = _openLev(alice, XAU, XAU_USD, 1000e18, 1); // never liquidatable
        uint256 otherAsset = _openLev(bob, XAG, 50e18, 500e18, 5); // silver
        uint256 alreadyClosed = _openLev(alice, XAU, XAU_USD, 600e18, 5);
        _skipHoldTime();
        _close(alice, alreadyClosed, XAU_USD);

        uint256[] memory ids = new uint256[](6);
        (ids[0], ids[1], ids[2], ids[3], ids[4], ids[5]) = (hitA, hitB, oneX, otherAsset, alreadyClosed, 999);
        assertEq(_liquidate(liquidator2, ids, 3200e18), 2); // only the two leveraged gold trades

        assertEq(uint8(engine.getTrade(hitA).status), uint8(TradingEngine.Status.Liquidated));
        assertEq(uint8(engine.getTrade(hitB).status), uint8(TradingEngine.Status.Liquidated));
        assertEq(uint8(engine.getTrade(oneX).status), uint8(TradingEngine.Status.Open));
        assertEq(uint8(engine.getTrade(otherAsset).status), uint8(TradingEngine.Status.Open));
    }

    function test_liquidate_onlyLiquidatorsOrAdmin() public {
        uint256 id = _openLev(alice, XAU, XAU_USD, 2000e18, 10);
        address[3] memory others = [alice, quoteSigner, signerAddrs[0]];
        for (uint256 i; i < 3; ++i) {
            TradingEngine.SignedPrice[] memory px = _px(XAU, 3000e18);
            vm.prank(others[i]);
            vm.expectRevert(abi.encodeWithSelector(TradingEngine.NotLiquidator.selector, others[i]));
            engine.liquidate(XAU, _one(id), px);
        }
        assertEq(_liquidate(admin, _one(id), 3000e18), 1); // the admin is the last-resort fallback
    }

    function test_liquidate_needsGenuineSignedPrices() public {
        uint256 id = _openLev(alice, XAU, XAU_USD, 2000e18, 10);
        TradingEngine.SignedPrice[] memory one = new TradingEngine.SignedPrice[](1);
        one[0] = _report(engine, signerPks[0], XAU, 3000e18, _now());
        vm.prank(liquidator); // a hacked bot with one signer's fake crash price
        vm.expectRevert(abi.encodeWithSelector(TradingEngine.NotEnoughPriceReports.selector, 1, 2));
        engine.liquidate(XAU, _one(id), one);

        (address fake, uint256 fakePk) = makeAddrAndKey("fake-signer");
        TradingEngine.SignedPrice[] memory forged = new TradingEngine.SignedPrice[](2);
        forged[0] = _report(engine, fakePk, XAU, 3000e18, _now());
        forged[1] = _report(engine, signerPks[0], XAU, 3000e18, _now());
        if (fake > signerAddrs[0]) (forged[0], forged[1]) = (forged[1], forged[0]);
        vm.prank(liquidator);
        vm.expectRevert(abi.encodeWithSelector(TradingEngine.UnknownPriceSigner.selector, fake));
        engine.liquidate(XAU, _one(id), forged);
        assertEq(uint8(engine.getTrade(id).status), uint8(TradingEngine.Status.Open));
    }

    function test_liquidate_blockedWhilePaused() public {
        uint256 id = _openLev(alice, XAU, XAU_USD, 2000e18, 10);
        vm.prank(admin);
        engine.pause();
        TradingEngine.SignedPrice[] memory px = _px(XAU, 3000e18);
        vm.prank(liquidator);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        engine.liquidate(XAU, _one(id), px);
    }

    function test_liquidate_worksOnDelistedAsset() public {
        uint256 id = _openLev(alice, XAU, XAU_USD, 2000e18, 10);
        vm.prank(admin);
        engine.setAssetTradable(_ids(XAU), false);
        assertEq(_liquidate(liquidator, _one(id), 3000e18), 1);
    }

    function test_liquidated_cannotBeSoldOrRefunded() public {
        uint256 id = _openLev(alice, XAU, XAU_USD, 2000e18, 10);
        _liquidate(liquidator, _one(id), 3000e18);
        _skipHoldTime();
        (TradingEngine.CloseQuote memory q, bytes memory sig) = _quoteClose(alice, id, XAU_USD);
        TradingEngine.SignedPrice[] memory px = _px(XAU, XAU_USD);
        vm.prank(alice);
        vm.expectPartialRevert(TradingEngine.TradeNotOpen.selector);
        engine.close(q, sig, px, 0);
        vm.prank(admin); // and nothing to refund: the admin refund skips it
        (uint256 refunded,) = engine.adminRefund(_one(id));
        assertEq(refunded, 0);
    }

    function test_liquidate_twice_secondIsSkipped() public {
        uint256 id = _openLev(alice, XAU, XAU_USD, 2000e18, 10);
        assertEq(_liquidate(liquidator, _one(id), 3000e18), 1);
        assertEq(_liquidate(liquidator2, _one(id), 3000e18), 0); // the backup bot finds nothing left
    }

    function test_refund_leveragedTrade_returnsMargin() public {
        uint256 id = _openLev(alice, XAU, XAU_USD, 2000e18, 10);
        vm.prank(admin);
        (, uint256 total) = engine.adminRefund(_one(id));
        assertEq(total, 1998e18); // stake minus the open fee, no leverage effect
    }

    // ───────────── stricter price age for liquidations ─────────────

    function _reportsAt(uint256 usd, uint256 at) internal view returns (TradingEngine.SignedPrice[] memory px) {
        px = new TradingEngine.SignedPrice[](2);
        px[0] = _report(engine, signerPks[0], XAU, usd, at);
        px[1] = _report(engine, signerPks[1], XAU, usd, at);
    }

    function test_liquidationAge_oldDipCannotBeUsedAfterRecovery() public {
        uint256 id = _openLev(alice, XAU, XAU_USD, 2000e18, 10); // liquidates at 3620
        uint256 dipAt = _now();
        TradingEngine.SignedPrice[] memory dip = _reportsAt(3619e18, dipAt); // a 1-second dip
        vm.warp(dipAt + 40); // 40 s later gold has recovered; a bot still holds the old dip report
        vm.prank(liquidator);
        vm.expectRevert(abi.encodeWithSelector(TradingEngine.PriceReportStale.selector, dipAt, 15));
        engine.liquidate(XAU, _one(id), dip);
        assertEq(uint8(engine.getTrade(id).status), uint8(TradingEngine.Status.Open));
    }

    function test_liquidationAge_15sAccepted_16sRejected() public {
        uint256 id = _openLev(alice, XAU, XAU_USD, 2000e18, 10);
        uint256 at = _now();
        TradingEngine.SignedPrice[] memory px = _reportsAt(3000e18, at);
        vm.warp(at + 16);
        vm.prank(liquidator);
        vm.expectRevert(abi.encodeWithSelector(TradingEngine.PriceReportStale.selector, at, 15));
        engine.liquidate(XAU, _one(id), px);

        vm.warp(at + 15);
        vm.prank(liquidator);
        assertEq(engine.liquidate(XAU, _one(id), px), 1);
    }

    function test_liquidationAge_normalTradesKeepTheLongerWindow() public {
        uint256 at = _now();
        (TradingEngine.OpenQuote memory q, bytes memory sig) = _quoteOpenLev(alice, XAU, 1000e18, 1, XAU_USD);
        q.deadline = at + 60;
        sig = _sign(quoteSignerPk, engine.hashOpenQuote(q));
        TradingEngine.SignedPrice[] memory px = _reportsAt(XAU_USD, at);
        vm.warp(at + 40); // the user took 40 s to confirm in the wallet: still fine for a buy
        vm.prank(alice);
        engine.open(q, sig, px, type(uint256).max);
    }

    function test_liquidationAge_adjustableWithinLimits() public {
        bytes32 adminRole = engine.DEFAULT_ADMIN_ROLE();
        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, alice, adminRole)
        );
        engine.setLiquidationReportAge(10);

        vm.startPrank(admin);
        vm.expectPartialRevert(TradingEngine.ReportAgeOutOfRange.selector);
        engine.setLiquidationReportAge(4);
        vm.expectPartialRevert(TradingEngine.ReportAgeOutOfRange.selector);
        engine.setLiquidationReportAge(61);
        vm.expectEmit(false, false, false, true);
        emit TradingEngine.LiquidationReportAgeSet(10);
        engine.setLiquidationReportAge(10);
        vm.stopPrank();
        assertEq(engine.getConfig().oracle.maxLiquidationReportAge, 10);
    }

    // ═════════════════════════════ liquidator bots ═══════════════════

    function test_liquidators_getterAndCheck() public view {
        (address a, address b) = engine.liquidators();
        assertEq(a, liquidator);
        assertEq(b, liquidator2);
        assertTrue(engine.isLiquidator(liquidator));
        assertFalse(engine.isLiquidator(alice));
        assertFalse(engine.isLiquidator(address(0)));
    }

    function test_setLiquidator_replacesOneBot() public {
        address newBot = makeAddr("new-aws-bot");
        vm.expectEmit(true, false, false, true);
        emit TradingEngine.LiquidatorUpdated(0, liquidator, newBot);
        vm.prank(admin);
        engine.setLiquidator(0, newBot);

        uint256 id = _openLev(alice, XAU, XAU_USD, 2000e18, 10);
        TradingEngine.SignedPrice[] memory px = _px(XAU, 3000e18);
        vm.prank(liquidator); // old bot: rejected
        vm.expectRevert(abi.encodeWithSelector(TradingEngine.NotLiquidator.selector, liquidator));
        engine.liquidate(XAU, _one(id), px);
        assertEq(_liquidate(newBot, _one(id), 3000e18), 1);
        assertTrue(engine.isLiquidator(liquidator2)); // the other slot was untouched
    }

    function test_setLiquidator_onlyAdmin_andChecks() public {
        bytes32 adminRole = engine.DEFAULT_ADMIN_ROLE();
        vm.prank(liquidator); // a bot cannot replace bots
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, liquidator, adminRole)
        );
        engine.setLiquidator(1, liquidator);

        vm.startPrank(admin);
        vm.expectRevert(TradingEngine.ZeroAddress.selector);
        engine.setLiquidator(0, address(0));
        vm.expectRevert(abi.encodeWithSelector(TradingEngine.DuplicateAddress.selector, liquidator2));
        engine.setLiquidator(0, liquidator2); // both slots the same bot = no backup
        vm.expectRevert(abi.encodeWithSelector(TradingEngine.InvalidSlot.selector, 2));
        engine.setLiquidator(2, makeAddr("x"));
        vm.stopPrank();
    }

    // ═════════════════════════════ adjustable settings ═══════════════

    function test_setLeverageParams_changesRuleForNewTradesOnly() public {
        uint256 old = _openLev(alice, XAU, XAU_USD, 2000e18, 10);
        vm.prank(admin);
        engine.setLeverageParams(
            TradingEngine.LeverageParams({
                highLeverageFrom: 5000e18, lowLeverage: 3, highLeverage: 20, liquidationLossBps: 9000
            })
        );
        assertEq(engine.getTrade(old).liquidationUsd, 3620e18); // the open trade keeps its terms

        _expectOpenRevert(
            alice, 2000e18, 10, abi.encodeWithSelector(TradingEngine.LeverageNotAllowed.selector, 10, 2000e18)
        );
        uint256 a = _openLev(alice, XAU, XAU_USD, 2000e18, 3);
        uint256 b = _openLev(bob, XAU, XAU_USD, 5000e18, 20);
        assertEq(engine.getTrade(a).liquidationUsd, 2800e18); // 4000 x (3 - 0.9) / 3
        assertEq(engine.getTrade(b).liquidationUsd, 3820e18); // 4000 x (20 - 0.9) / 20
    }

    function test_setLeverageParams_canSwitchOffLeverage() public {
        vm.prank(admin);
        engine.setLeverageParams(
            TradingEngine.LeverageParams({
                highLeverageFrom: 1000e18, lowLeverage: 1, highLeverage: 0, liquidationLossBps: 9500
            })
        );
        _expectOpenRevert(
            alice, 500e18, 5, abi.encodeWithSelector(TradingEngine.LeverageNotAllowed.selector, 5, 500e18)
        );
        _expectOpenRevert(
            alice, 2000e18, 10, abi.encodeWithSelector(TradingEngine.LeverageNotAllowed.selector, 10, 2000e18)
        );
        _openLev(alice, XAU, XAU_USD, 2000e18, 1); // 1x still works
    }

    function test_setLeverageParams_onlyAdmin_andHardLimits() public {
        TradingEngine.LeverageParams memory lp = defaultLeverage();
        bytes32 adminRole = engine.DEFAULT_ADMIN_ROLE();
        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, alice, adminRole)
        );
        engine.setLeverageParams(lp);

        vm.startPrank(admin);
        lp.highLeverage = 101; // above MAX_LEVERAGE
        vm.expectPartialRevert(TradingEngine.LeverageTooHigh.selector);
        engine.setLeverageParams(lp);
        lp = defaultLeverage();
        lp.liquidationLossBps = 10_000; // a 100% loss level would leave nothing to stop at
        vm.expectPartialRevert(TradingEngine.InvalidLiquidationLoss.selector);
        engine.setLeverageParams(lp);
        lp.liquidationLossBps = 0;
        vm.expectPartialRevert(TradingEngine.InvalidLiquidationLoss.selector);
        engine.setLeverageParams(lp);
        vm.stopPrank();
    }

    // ═════════════════════════════ fuzz ═════════════════════════════

    function testFuzz_leveraged_neverPaysNegative_acfConserved(uint256 amount, uint256 exitUsd, bool high) public {
        amount = high ? bound(amount, 1000e18, 9000e18) : bound(amount, 1e18, 999e18);
        uint256 lev = high ? 10 : 5;
        exitUsd = bound(exitUsd, 2000e18, 4400e18); // -50% .. +10%
        uint256 aliceBefore = acf.balanceOf(alice);
        uint256 id = _openLev(alice, XAU, XAU_USD, amount, lev);
        _skipHoldTime();
        uint256 payout = _close(alice, id, exitUsd);
        assertEq(acf.balanceOf(alice), aliceBefore - amount + payout); // never charged beyond the stake
        assertEq(acf.balanceOf(alice) + treasury.balance(), aliceBefore + TREASURY_FUND);
        if (exitUsd <= engine.getTrade(id).liquidationUsd) assertLe(payout, amount / 20 + 1); // at most ~5% left
    }
}
