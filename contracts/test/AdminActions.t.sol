// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {BaseTest} from "./Base.t.sol";
import {Treasury} from "../src/Treasury.sol";
import {TradingEngine} from "../src/TradingEngine.sol";
import {MockACF} from "../src/mocks/MockACF.sol";

/// @dev Admin "refund everything" button, and switching to a new ACF token.
contract AdminActionsTest is BaseTest {
    function _status(uint256 id) internal view returns (TradingEngine.Status) {
        return engine.getTrade(id).status;
    }

    // ═════════════════════════════ adminRefund ═══════════════════════

    function test_adminRefund_closesAllAtBuyPrice() public {
        uint256 a = _openLev(alice, XAU, XAU_USD, 1000e18, 1);
        uint256 b = _openLev(bob, XAU, XAU_USD, 500e18, 5);
        uint256 c = _openLev(alice, XAU, XAU_USD, 2000e18, 10);
        uint256 aliceBefore = acf.balanceOf(alice);
        uint256 bobBefore = acf.balanceOf(bob);
        uint256 treasuryBefore = treasury.balance();

        // the price has moved a lot: it doesn't matter, every trade closes at its buy price
        acfPrice.setPrice(0.9e8);

        uint256[] memory ids = new uint256[](3);
        (ids[0], ids[1], ids[2]) = (a, b, c);
        vm.prank(admin);
        (uint256 refunded, uint256 total) = engine.adminRefund(ids);

        assertEq(refunded, 3);
        assertEq(total, 999e18 + 499.5e18 + 1998e18); // each stake minus the 0.1% open fee
        assertEq(acf.balanceOf(alice), aliceBefore + 999e18 + 1998e18);
        assertEq(acf.balanceOf(bob), bobBefore + 499.5e18);
        assertEq(treasury.balance(), treasuryBefore - total);
        for (uint256 i; i < 3; ++i) {
            TradingEngine.Trade memory t = engine.getTrade(ids[i]);
            assertEq(uint8(t.status), uint8(TradingEngine.Status.Closed));
            assertEq(t.exitUsd, t.entryUsd);
            assertEq(t.payout, t.margin);
        }
        assertEq(engine.openInterest(XAU), 0);
        (uint64 openTrades,,,, uint64 refundedCount,,,,) = engine.stats();
        assertEq(openTrades, 0);
        assertEq(refundedCount, 3);
    }

    function test_adminRefund_emitsRefundEvents() public {
        uint256 a = _open(alice, XAU, XAU_USD, 1000e18);
        uint256[] memory ids = new uint256[](1);
        ids[0] = a;
        vm.expectEmit(true, true, true, true, address(treasury));
        emit Treasury.Paid(a, alice, bytes32("XAU"), 999e18, 3); // kind 3 = admin refund
        vm.expectEmit(true, true, false, true, address(engine));
        emit TradingEngine.TradeRefunded(a, alice, 999e18);
        vm.prank(admin);
        engine.adminRefund(ids);
    }

    function test_adminRefund_skipsClosedLiquidatedAndUnknown() public {
        uint256 open1 = _open(alice, XAU, XAU_USD, 1000e18);
        uint256 sold = _open(bob, XAU, XAU_USD, 100e18);
        uint256 liq = _openLev(bob, XAU, XAU_USD, 2000e18, 10);
        _skipHoldTime();
        _close(bob, sold, XAU_USD);
        uint256[] memory one = new uint256[](1);
        one[0] = liq;
        TradingEngine.SignedPrice[] memory px = _px(XAU, 3000e18);
        vm.prank(liquidator);
        engine.liquidate(XAU, one, px);

        uint256[] memory ids = new uint256[](4);
        (ids[0], ids[1], ids[2], ids[3]) = (open1, sold, liq, 999);
        vm.prank(admin);
        (uint256 refunded, uint256 total) = engine.adminRefund(ids);
        assertEq(refunded, 1);
        assertEq(total, 999e18);
        assertEq(uint8(_status(liq)), uint8(TradingEngine.Status.Liquidated)); // untouched
    }

    function test_adminRefund_skipsBlacklistedOwners() public {
        uint256 a = _open(alice, XAU, XAU_USD, 1000e18);
        uint256 b = _open(bob, XAU, XAU_USD, 1000e18);
        address[] memory bl = new address[](1);
        bl[0] = alice;
        vm.prank(admin);
        engine.setBlacklisted(bl, true);
        uint256[] memory ids = new uint256[](2);
        (ids[0], ids[1]) = (a, b);
        vm.prank(admin);
        (uint256 refunded,) = engine.adminRefund(ids);
        assertEq(refunded, 1);
        assertEq(uint8(_status(a)), uint8(TradingEngine.Status.Open)); // can be refunded after unblocking
    }

    function test_adminRefund_worksWhilePausedOrLive_noRefundModeNeeded() public {
        uint256 a = _open(alice, XAU, XAU_USD, 1000e18);
        uint256 b = _open(bob, XAU, XAU_USD, 1000e18);
        uint256[] memory ids = new uint256[](1);
        ids[0] = a;
        vm.prank(admin);
        engine.adminRefund(ids); // live trading
        vm.prank(admin);
        engine.pause();
        ids[0] = b;
        vm.prank(admin);
        (uint256 refunded,) = engine.adminRefund(ids); // paused
        assertEq(refunded, 1);
    }

    function test_adminRefund_onlyAdmin() public {
        uint256 a = _open(alice, XAU, XAU_USD, 1000e18);
        uint256[] memory ids = new uint256[](1);
        ids[0] = a;
        bytes32 adminRole = engine.DEFAULT_ADMIN_ROLE();
        address[3] memory others = [alice, quoteSigner, liquidator];
        for (uint256 i; i < 3; ++i) {
            vm.prank(others[i]);
            vm.expectRevert(
                abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, others[i], adminRole)
            );
            engine.adminRefund(ids);
        }
    }

    function test_adminRefund_failsAsAWholeIfTreasuryIsShort() public {
        uint256 a = _open(alice, XAU, XAU_USD, 1000e18);
        uint256 b = _open(bob, XAU, XAU_USD, 1000e18);
        uint256 bal = treasury.balance();
        vm.prank(admin);
        treasury.withdraw(admin, bal - 1500e18); // leaves 1,500: enough for one refund, not two
        uint256[] memory ids = new uint256[](2);
        (ids[0], ids[1]) = (a, b);
        vm.prank(admin);
        vm.expectPartialRevert(Treasury.InsufficientTreasuryBalance.selector);
        engine.adminRefund(ids);
        assertEq(uint8(_status(a)), uint8(TradingEngine.Status.Open)); // nothing half-done
    }

    // ═════════════════════════════ setAcfTokenAndTreasury ════════════

    function _newTokenSetup() internal returns (MockACF newAcf, Treasury t2) {
        newAcf = new MockACF();
        t2 = new Treasury(admin, newAcf);
        bytes32 engineRole = t2.ENGINE_ROLE();
        vm.prank(admin);
        t2.grantRole(engineRole, address(engine));
        newAcf.mint(admin, 1_000_000e18);
        vm.startPrank(admin);
        newAcf.approve(address(t2), 1_000_000e18);
        t2.fund(1_000_000e18);
        vm.stopPrank();
    }

    function test_newToken_openTradesPaidInNewToken_oneToOne() public {
        uint256 id = _open(alice, XAU, XAU_USD, 1000e18); // staked in the old token
        (MockACF newAcf, Treasury t2) = _newTokenSetup();

        vm.expectEmit(true, true, false, false);
        emit TradingEngine.AcfTokenChanged(address(acf), address(newAcf));
        vm.prank(admin);
        engine.setAcfTokenAndTreasury(newAcf, t2);
        assertEq(address(engine.acf()), address(newAcf));
        assertEq(address(engine.treasury()), address(t2));

        _skipHoldTime();
        uint256 payout = _close(alice, id, XAU_USD);
        assertEq(newAcf.balanceOf(alice), payout); // paid in the new token, 1:1
        assertEq(payout, 998.001e18);
    }

    function test_newToken_newStakesUseNewToken() public {
        (MockACF newAcf, Treasury t2) = _newTokenSetup();
        vm.prank(admin);
        engine.setAcfTokenAndTreasury(newAcf, t2);
        newAcf.mint(bob, 1000e18);
        vm.prank(bob);
        newAcf.approve(address(engine), type(uint256).max);
        _open(bob, XAU, XAU_USD, 500e18);
        assertEq(t2.balance(), 1_000_500e18);
        assertEq(newAcf.balanceOf(bob), 500e18);
    }

    function test_newToken_mismatchedTreasuryRejected() public {
        MockACF newAcf = new MockACF();
        // a Treasury for the OLD token: would take new stakes but pay in another token
        vm.prank(admin);
        vm.expectRevert(
            abi.encodeWithSelector(TradingEngine.TokenTreasuryMismatch.selector, address(newAcf), address(acf))
        );
        engine.setAcfTokenAndTreasury(newAcf, treasury);
    }

    function test_newToken_onlyAdmin_andNoZero() public {
        (MockACF newAcf, Treasury t2) = _newTokenSetup();
        bytes32 adminRole = engine.DEFAULT_ADMIN_ROLE();
        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, alice, adminRole)
        );
        engine.setAcfTokenAndTreasury(newAcf, t2);
        vm.prank(admin);
        vm.expectRevert(TradingEngine.ZeroAddress.selector);
        engine.setAcfTokenAndTreasury(MockACF(address(0)), t2);
    }

    function test_adminRefund_treasuryEventSaysKind3() public {
        uint256 a = _open(alice, XAU, XAU_USD, 1000e18);
        vm.expectEmit(true, true, true, true, address(treasury));
        emit Treasury.Paid(a, alice, bytes32("XAU"), 999e18, 3); // kind 3 = admin refund
        vm.prank(admin);
        engine.adminRefund(_tradeIds(a));
    }

    function test_assetIdIsTheCodeAsText() public pure {
        // explorers and the dashboard show this as "XAU"
        assertEq(bytes32("XAU"), bytes32(0x5841550000000000000000000000000000000000000000000000000000000000));
    }
}
