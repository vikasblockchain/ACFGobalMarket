// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {BaseTest} from "./Base.t.sol";
import {Treasury} from "../src/Treasury.sol";
import {TradingEngine} from "../src/TradingEngine.sol";

/// @dev The errors users and support see most carry the exact values needed to explain them.
contract ErrorsTest is BaseTest {
    function test_quoteForAnotherWallet_namesBothWallets() public {
        (TradingEngine.OpenQuote memory q, bytes memory sig) = _quoteOpen(alice, XAU, 100e18, XAU_USD);
        TradingEngine.SignedPrice[] memory px = _px(XAU, XAU_USD);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(TradingEngine.NotQuotedTrader.selector, bob, alice));
        engine.open(q, sig, px, type(uint256).max);
    }

    function test_expiredQuote_showsDeadlineAndTime() public {
        (TradingEngine.OpenQuote memory q, bytes memory sig) = _quoteOpen(alice, XAU, 100e18, XAU_USD);
        vm.warp(q.deadline + 5);
        TradingEngine.SignedPrice[] memory px = _px(XAU, XAU_USD);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(TradingEngine.QuoteExpired.selector, q.deadline, q.deadline + 5));
        engine.open(q, sig, px, type(uint256).max);
    }

    function test_usedQuote_showsWalletAndNonce() public {
        (TradingEngine.OpenQuote memory q, bytes memory sig) = _quoteOpen(alice, XAU, 100e18, XAU_USD);
        TradingEngine.SignedPrice[] memory px = _px(XAU, XAU_USD);
        vm.startPrank(alice);
        engine.open(q, sig, px, type(uint256).max);
        vm.expectRevert(abi.encodeWithSelector(TradingEngine.NonceAlreadyUsed.selector, alice, q.nonce));
        engine.open(q, sig, px, type(uint256).max);
        vm.stopPrank();
    }

    function test_entryPriceAboveLimit_showsBothPrices() public {
        (TradingEngine.OpenQuote memory q, bytes memory sig) = _quoteOpen(alice, XAU, 100e18, XAU_USD);
        TradingEngine.SignedPrice[] memory px = _px(XAU, XAU_USD);
        acfPrice.setPrice(0.8e8); // ACF -20%: gold costs 5000 ACF instead of 4000
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(TradingEngine.EntryPriceAboveLimit.selector, 5000e18, 4020e18));
        engine.open(q, sig, px, 4020e18);
    }

    function test_payoutBelowMinimum_showsBothAmounts() public {
        uint256 id = _open(alice, XAU, XAU_USD, 1000e18);
        _skipHoldTime();
        (TradingEngine.CloseQuote memory q, bytes memory sig) = _quoteClose(alice, id, XAU_USD);
        TradingEngine.SignedPrice[] memory px = _px(XAU, XAU_USD);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(TradingEngine.PayoutBelowMinimum.selector, 998.001e18, 999e18));
        engine.close(q, sig, px, 999e18);
    }

    function test_sellingAClosedTrade_showsIdAndStatus() public {
        uint256 id = _open(alice, XAU, XAU_USD, 1000e18);
        _skipHoldTime();
        _close(alice, id, XAU_USD);
        (TradingEngine.CloseQuote memory q, bytes memory sig) = _quoteClose(alice, id, XAU_USD);
        TradingEngine.SignedPrice[] memory px = _px(XAU, XAU_USD);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(TradingEngine.TradeNotOpen.selector, id, TradingEngine.Status.Closed));
        engine.close(q, sig, px, 0);
    }

    function test_sellingSomeoneElsesTrade_namesTradeAndOwner() public {
        uint256 id = _open(alice, XAU, XAU_USD, 1000e18);
        _skipHoldTime();
        (TradingEngine.CloseQuote memory q, bytes memory sig) = _quoteClose(bob, id, XAU_USD);
        TradingEngine.SignedPrice[] memory px = _px(XAU, XAU_USD);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(TradingEngine.NotTradeOwner.selector, id, bob, alice));
        engine.close(q, sig, px, 0);
    }

    function test_sellingTooEarly_showsWhen() public {
        uint256 id = _open(alice, XAU, XAU_USD, 1000e18);
        uint256 openedAt = _now();
        (TradingEngine.CloseQuote memory q, bytes memory sig) = _quoteClose(alice, id, XAU_USD);
        TradingEngine.SignedPrice[] memory px = _px(XAU, XAU_USD);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(TradingEngine.HoldTimeNotElapsed.selector, id, openedAt + 60));
        engine.close(q, sig, px, 0);
    }

    function test_badPriceReportSignature_saysWhichReport() public {
        TradingEngine.SignedPrice[] memory px = _px(XAU, XAU_USD);
        px[1].signature = hex"1234"; // malformed
        (TradingEngine.OpenQuote memory q, bytes memory sig) = _quoteOpen(alice, XAU, 100e18, XAU_USD);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(TradingEngine.InvalidPriceReportSignature.selector, 1));
        engine.open(q, sig, px, type(uint256).max);
    }

    function test_malformedQuoteSignature() public {
        (TradingEngine.OpenQuote memory q,) = _quoteOpen(alice, XAU, 100e18, XAU_USD);
        TradingEngine.SignedPrice[] memory px = _px(XAU, XAU_USD);
        vm.prank(alice);
        vm.expectRevert(TradingEngine.InvalidQuoteSignature.selector);
        engine.open(q, hex"00", px, type(uint256).max);
    }

    function test_adminSettings_reportTheValueAndTheLimit() public {
        TradingEngine.Params memory p = defaultParams();
        p.openFeeBps = 600;
        vm.prank(admin);
        vm.expectRevert(abi.encodeWithSelector(TradingEngine.FeeTooHigh.selector, 600, 500));
        engine.setParams(p);

        TradingEngine.LeverageParams memory lp = defaultLeverage();
        lp.highLeverage = 150;
        vm.prank(admin);
        vm.expectRevert(abi.encodeWithSelector(TradingEngine.LeverageTooHigh.selector, 150, 100));
        engine.setLeverageParams(lp);

        vm.prank(admin);
        vm.expectRevert(abi.encodeWithSelector(TradingEngine.ReportAgeOutOfRange.selector, 61, 5, 60));
        engine.setLiquidationReportAge(61);

        vm.prank(admin);
        vm.expectRevert(abi.encodeWithSelector(TradingEngine.InvalidAcfPriceBounds.selector, 5e18, 1e18));
        engine.setAcfPriceBounds(5e18, 1e18);

        address[] memory one = new address[](1);
        one[0] = alice;
        vm.prank(admin);
        vm.expectRevert(abi.encodeWithSelector(TradingEngine.InvalidSignerSet.selector, 1, 2));
        engine.setPriceSigners(one, 2);
    }

    function test_treasury_errors() public {
        vm.startPrank(admin);
        vm.expectRevert(Treasury.ZeroAmount.selector);
        treasury.fund(0);
        vm.expectRevert(Treasury.ZeroAddress.selector);
        treasury.withdraw(address(0), 1e18);
        uint256 bal = treasury.balance();
        vm.expectRevert(abi.encodeWithSelector(Treasury.InsufficientTreasuryBalance.selector, bal + 1, bal));
        treasury.withdraw(admin, bal + 1);
        vm.stopPrank();
    }

    // ───────────── fixes from the independent review ─────────────

    function test_quoteDeadlineTooFar_rejected() public {
        TradingEngine.OpenQuote memory q =
            TradingEngine.OpenQuote(alice, XAU, 100e18, 1, XAU_USD, ++nonceCounter, _now() + 1 hours);
        bytes memory sig = _sign(quoteSignerPk, engine.hashOpenQuote(q));
        TradingEngine.SignedPrice[] memory px = _px(XAU, XAU_USD);
        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(TradingEngine.QuoteDeadlineTooFar.selector, _now() + 1 hours, _now() + 60)
        );
        engine.open(q, sig, px, type(uint256).max);
    }

    function test_hugePageSizes_doNotRevert() public {
        _open(alice, XAU, XAU_USD, 10e18);
        assertEq(engine.getTrades(1, type(uint256).max).length, 1);
        assertEq(engine.getUserTradeIds(alice, 0, type(uint256).max).length, 1);
        (uint256[] memory ids, TradingEngine.Trade[] memory mine) = engine.getUserTrades(alice, 0, type(uint256).max);
        assertEq(mine.length, 1);
        assertEq(ids.length, 1);
        assertEq(engine.getBlacklist(0, type(uint256).max).length, 0);
    }

    function test_futureDatedReport_liquidationLifetimeBounded() public {
        uint256 id = _openLev(alice, XAU, XAU_USD, 2000e18, 10);
        uint256 t0 = _now();
        TradingEngine.SignedPrice[] memory px = new TradingEngine.SignedPrice[](2);
        px[0] = _report(engine, signerPks[0], XAU, 3000e18, t0 + 15); // dated 15 s ahead (the maximum)
        px[1] = _report(engine, signerPks[1], XAU, 3000e18, t0 + 15);
        vm.warp(t0 + 31); // 31 s after signing: expired
        vm.prank(liquidator);
        vm.expectPartialRevert(TradingEngine.PriceReportStale.selector);
        engine.liquidate(XAU, _ids1(id), px);
    }

    function _ids1(uint256 id) internal pure returns (uint256[] memory l) {
        l = new uint256[](1);
        l[0] = id;
    }
}

