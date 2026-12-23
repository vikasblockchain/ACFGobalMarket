// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {BaseTest} from "./Base.t.sol";
import {TradingEngine} from "../src/TradingEngine.sol";

/// @dev Checks the money maths against results worked out BY HAND (see each `expected` value).
///      Fees are 0.1% on open and close. Run with -vv to see the table:
///        forge test --match-contract NumbersTest -vv
///
///      Hand formula (USD in, USD out, paid in ACF):
///        margin     = stake x 0.999                     (ACF)
///        marginUsd  = margin x ACF/USD at the buy
///        equityUsd  = marginUsd x (1 + leverage x goldMove%)    never below 0
///        payout     = equityUsd / ACF/USD at the sell x 0.999   (ACF)
contract NumbersTest is BaseTest {
    struct Scenario {
        string name;
        uint256 stake; // ACF
        uint256 lev;
        uint256 goldIn; // USD
        uint256 goldOut; // USD
        uint256 acfIn; // ACF/USD at the buy, 8 decimals (mock)
        uint256 acfOut; // ACF/USD at the sell
        bool liquidate; // the bot liquidates instead of the user selling
        uint256 expectedPayout; // ACF, worked out by hand
    }

    function _scenarios() internal pure returns (Scenario[10] memory s) {
        // 1x: gold +1.67% -> equity $2997 x 3050/3000 = $3046.95 -> x 0.999 = 3043.90305
        s[0] = Scenario("1x  gold 3000->3050, ACF $1->$1", 3000e18, 1, 3000e18, 3050e18, 1e8, 1e8, false, 3043.90305e18);
        // 10x: +1.67% x 10 = +16.67% -> $2997 x 1.16667 = $3496.50 / $0.75 = 4662 ACF x 0.999
        s[1] = Scenario(
            "10x gold 3000->3050, ACF $1->$0.75", 3000e18, 10, 3000e18, 3050e18, 1e8, 0.75e8, false, 4657.338e18
        );
        // same trade, ACF unchanged: $3496.50 / $1 x 0.999 (same USD result as s[1])
        s[2] = Scenario("10x gold 3000->3050, ACF $1->$1", 3000e18, 10, 3000e18, 3050e18, 1e8, 1e8, false, 3493.0035e18);
        // 10x loss: -1.67% x 10 = -16.67% -> $2997 x 0.83333 = $2497.50 x 0.999
        s[3] = Scenario("10x gold 3000->2950, ACF $1->$1", 3000e18, 10, 3000e18, 2950e18, 1e8, 1e8, false, 2495.0025e18);
        // 5x: +2% x 5 = +10% -> $499.50 x 1.1 = $549.45 / $1.25 = 439.56 ACF x 0.999
        s[4] = Scenario(
            "5x  gold 3000->3060, ACF $1->$1.25", 500e18, 5, 3000e18, 3060e18, 1e8, 1.25e8, false, 439.12044e18
        );
        // 5x, ACF $0.80 throughout: margin 799.2 ACF = $639.36; +10% x 5 = +50% -> $959.04 / $0.80 x 0.999
        s[5] = Scenario(
            "5x  gold 3000->3300, ACF $0.8->$0.8", 800e18, 5, 3000e18, 3300e18, 0.8e8, 0.8e8, false, 1197.6012e18
        );
        // 1x, gold flat, ACF doubles: $999 back = 499.5 ACF x 0.999 (no gain or loss from ACF)
        s[6] = Scenario("1x  gold flat, ACF $1->$2", 1000e18, 1, 3000e18, 3000e18, 1e8, 2e8, false, 499.0005e18);
        // 10x liquidation at -9.5% ($2715): payout 0, the stake stays in the Treasury
        s[7] = Scenario("10x gold 3000->2715 (liquidated)", 2000e18, 10, 3000e18, 2715e18, 1e8, 1e8, true, 0);
        // 10x sold by the user after a -12% fall: equity below zero -> 0, never negative
        s[8] = Scenario("10x gold 3000->2640, user sells", 2000e18, 10, 3000e18, 2640e18, 1e8, 1e8, false, 0);
        // 5x liquidation at -19% ($2430), ACF moved too (it plays no part)
        s[9] = Scenario(
            "5x  gold 3000->2430 (liquidated), ACF $1->$1.4", 600e18, 5, 3000e18, 2430e18, 1e8, 1.4e8, true, 0
        );
    }

    function test_scenarios_matchHandCalculations() public {
        Scenario[10] memory s = _scenarios();
        emit log("scenario | stake ACF | payout ACF | USD in | USD out | USD profit");
        for (uint256 i; i < s.length; ++i) {
            _runScenario(s[i]);
        }
    }

    function _runScenario(Scenario memory sc) internal {
        address trader = makeAddr(sc.name);
        _fundUser(trader, sc.stake);
        acfPrice.setPrice(sc.acfIn);
        uint256 id = _openLev(trader, XAU, sc.goldIn, sc.stake, sc.lev);
        _skipHoldTime();
        acfPrice.setPrice(sc.acfOut);

        uint256 payout;
        if (sc.liquidate) {
            uint256[] memory ids = new uint256[](1);
            ids[0] = id;
            TradingEngine.SignedPrice[] memory px = _px(XAU, sc.goldOut);
            vm.prank(liquidator);
            assertEq(engine.liquidate(XAU, ids, px), 1, sc.name);
        } else {
            payout = _close(trader, id, sc.goldOut);
        }
        assertEq(payout, sc.expectedPayout, sc.name);
        assertEq(acf.balanceOf(trader), payout, sc.name); // the trader really received it

        uint256 usdIn = sc.stake * sc.acfIn / 1e8;
        uint256 usdOut = payout * sc.acfOut / 1e8;
        emit log(sc.name);
        emit log_named_decimal_uint("   payout ACF  ", payout, 18);
        emit log_named_decimal_uint("   USD in      ", usdIn, 18);
        emit log_named_decimal_uint("   USD out     ", usdOut, 18);
        emit log_named_decimal_int("   USD profit  ", int256(usdOut) - int256(usdIn), 18);
    }

    /// @dev "Profit = stake in USD x leverage x gold move" (before fees), whatever ACF does.
    function test_profitRule_stakeTimesLeverageTimesMove() public {
        // the user's own example: $3,000 at 10x, gold +$50 on $3,000 -> about +$500
        acfPrice.setPrice(1e8);
        uint256 id = _openLev(alice, XAU, 3000e18, 3000e18, 10);
        _skipHoldTime();
        acfPrice.setPrice(0.75e8);
        uint256 payout = _close(alice, id, 3050e18);
        uint256 usdOut = payout * 0.75e18 / 1e18;
        int256 profitUsd = int256(usdOut) - 3000e18;
        assertEq(profitUsd, 493.0035e18); // $500 from gold minus the two 0.1% fees ($3 + ~$3.50)
    }

    /// @dev Thousands of random trades: the engine always pays what the hand formula says.
    function testFuzz_payoutMatchesFormula(
        uint256 stake,
        uint256 levSeed,
        uint256 goldIn,
        uint256 movePct,
        uint256 acfInSeed,
        uint256 acfOutSeed
    ) public {
        stake = bound(stake, 10e18, 50_000e18);
        uint256 lev = levSeed % 2 == 0 ? 1 : (stake < 1000e18 ? 5 : 10);
        goldIn = bound(goldIn, 100e18, 10_000e18);
        movePct = bound(movePct, 0, 4000); // gold from -20% to +20% (in 0.01% steps)
        uint256 goldOut = goldIn * (8000 + movePct) / 10_000;
        uint256 acfIn = bound(acfInSeed, 0.2e8, 5e8);
        uint256 acfOut = bound(acfOutSeed, 0.2e8, 5e8);

        // a Treasury large enough for any combination (a short Treasury is tested elsewhere)
        acf.mint(admin, 1e30);
        vm.startPrank(admin);
        acf.approve(address(treasury), 1e30);
        treasury.fund(1e30);
        vm.stopPrank();

        address trader = makeAddr("fuzzer");
        _fundUser(trader, stake);
        acfPrice.setPrice(acfIn);
        uint256 id = _openLev(trader, XAU, goldIn, stake, lev);
        _skipHoldTime();
        acfPrice.setPrice(acfOut);
        if (lev > 1 && goldOut <= engine.getTrade(id).liquidationUsd) return; // liquidation zone: covered above
        uint256 payout = _close(trader, id, goldOut);

        // independent reference, written from the hand formula (higher precision, then compared)
        uint256 marginUsd = (stake - stake / 1000) * acfIn * 1e10 / 1e18; // 8-dec mock -> 18 dec
        int256 move = int256(goldOut) - int256(goldIn);
        int256 equity = int256(marginUsd) + int256(marginUsd) * int256(lev) * move / int256(goldIn);
        uint256 expected = equity <= 0 ? 0 : uint256(equity) * 1e18 / (acfOut * 1e10);
        expected -= expected / 1000; // 0.1% close fee
        // equal up to integer rounding (a tiny fraction of one ACF unit)
        assertApproxEqAbs(payout, expected, 1e9);

        // and the trader's USD result depends on the gold move only: USD out = USD equity minus the
        // close fee, whatever ACF/USD was at the buy or the sell
        if (equity > 0) {
            uint256 usdOut = payout * acfOut * 1e10 / 1e18;
            uint256 usdFromGold = uint256(equity) - uint256(equity) / 1000;
            assertApproxEqRel(usdOut, usdFromGold, 1e12); // within 0.0001%
        }
    }
}
