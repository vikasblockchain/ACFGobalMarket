// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {BaseTest} from "./Base.t.sol";
import {Treasury} from "../src/Treasury.sol";
import {TradingEngine} from "../src/TradingEngine.sol";

/// @dev Replacing the Treasury (e.g. Treasury 1 compromised). Positions live in the engine, so open
///      trades survive the switch and are paid from Treasury 2.
contract TreasuryMigrationTest is BaseTest {
    Treasury t2;

    function setUp() public override {
        super.setUp();
        t2 = new Treasury(admin, acf);
        bytes32 engineRole = t2.ENGINE_ROLE();
        vm.prank(admin);
        t2.grantRole(engineRole, address(engine));
    }

    function _fundT2(uint256 amount) internal {
        acf.mint(admin, amount);
        vm.startPrank(admin);
        acf.approve(address(t2), amount);
        t2.fund(amount);
        vm.stopPrank();
    }

    function _switch() internal {
        vm.startPrank(admin);
        engine.pause();
        engine.setTreasury(t2);
        engine.unpause();
        vm.stopPrank();
    }

    function test_switch_openTradesKept_andPaidFromNewTreasury() public {
        uint256 id = _open(alice, XAU, XAU_USD, 1000e18);
        TradingEngine.Trade memory before = engine.getTrade(id);
        uint256 t1Before = treasury.balance();
        _fundT2(10_000e18);

        vm.startPrank(admin);
        engine.pause();
        vm.expectEmit(true, true, false, false);
        emit TradingEngine.TreasuryChanged(address(treasury), address(t2));
        engine.setTreasury(t2);
        engine.unpause();
        vm.stopPrank();
        assertEq(address(engine.treasury()), address(t2));

        // the position is untouched: same owner, stake, units, entry price
        TradingEngine.Trade memory afterSwitch = engine.getTrade(id);
        assertEq(afterSwitch.owner, before.owner);
        assertEq(afterSwitch.acfIn, before.acfIn);
        assertEq(afterSwitch.units, before.units);
        assertEq(afterSwitch.entryUsd, before.entryUsd);
        assertEq(engine.openInterest(XAU), 1000e18);

        // selling it is paid by Treasury 2; Treasury 1 is no longer touched
        _skipHoldTime();
        uint256 payout = _close(alice, id, 4400e18);
        assertEq(payout, 1097.8011e18);
        assertEq(t2.balance(), 10_000e18 - payout);
        assertEq(treasury.balance(), t1Before);
    }

    function test_switch_newStakesGoToNewTreasury() public {
        _switch();
        _open(bob, XAU, XAU_USD, 500e18);
        assertEq(t2.balance(), 500e18);
    }

    function test_treasury1Drained_usersStillGetPaidFromTreasury2() public {
        uint256 id = _open(alice, XAU, XAU_USD, 1000e18);
        // Treasury 1's funds are gone (e.g. its admin key was stolen and everything withdrawn)
        uint256 all = treasury.balance();
        vm.prank(admin);
        treasury.withdraw(makeAddr("attacker"), all);
        assertEq(treasury.balance(), 0);

        // before the switch, the sell cannot be paid
        _skipHoldTime();
        (TradingEngine.CloseQuote memory q, bytes memory sig) = _quoteClose(alice, id, XAU_USD);
        TradingEngine.SignedPrice[] memory px = _px(XAU, XAU_USD);
        vm.prank(alice);
        vm.expectPartialRevert(Treasury.InsufficientTreasuryBalance.selector);
        engine.close(q, sig, px, 0);

        // new funded Treasury: the same position now sells normally
        _fundT2(5_000e18);
        _switch();
        assertGt(_close(alice, id, XAU_USD), 0);
    }

    function test_switch_adminRefundAlsoPaysFromNewTreasury() public {
        uint256 id = _open(alice, XAU, XAU_USD, 1000e18);
        _fundT2(5_000e18);
        vm.startPrank(admin);
        engine.pause();
        engine.setTreasury(t2);
        (, uint256 total) = engine.adminRefund(_tradeIds(id)); // e.g. stay paused and refund everyone
        vm.stopPrank();
        assertEq(total, 999e18);
        assertEq(t2.balance(), 5_000e18 - 999e18);
    }

    function test_oldTreasuryFundsCanBeMovedToNewOne() public {
        _switch();
        uint256 left = treasury.balance();
        vm.prank(admin);
        treasury.withdraw(address(t2), left); // if the old Treasury is still under your control
        assertEq(t2.balance(), left);
        assertEq(treasury.balance(), 0);
    }

    // ───────────── any time, admin only ─────────────

    function test_switch_anyTime_noPauseNeeded() public {
        uint256 id = _open(alice, XAU, XAU_USD, 1000e18);
        _fundT2(5_000e18);
        vm.prank(admin);
        engine.setTreasury(t2); // while trading is live: takes effect immediately
        assertFalse(engine.paused());
        assertEq(address(engine.treasury()), address(t2));
        _open(bob, XAU, XAU_USD, 100e18); // next buy already goes to Treasury 2
        assertEq(t2.balance(), 5_100e18);
        _skipHoldTime();
        assertGt(_close(alice, id, XAU_USD), 0);
    }

    function test_switch_onlyAdmin() public {
        bytes32 adminRole = engine.DEFAULT_ADMIN_ROLE();
        address[3] memory callers = [alice, quoteSigner, signerAddrs[0]];
        for (uint256 i; i < 3; ++i) {
            vm.prank(callers[i]);
            vm.expectRevert(
                abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, callers[i], adminRole)
            );
            engine.setTreasury(t2);
        }
    }

    function test_switch_rejectsZeroAddress() public {
        vm.prank(admin);
        vm.expectPartialRevert(TradingEngine.ZeroAddress.selector);
        engine.setTreasury(Treasury(address(0)));
    }

    function test_switch_toUnauthorisedTreasury_sellsFailUntilFixed() public {
        // no checks: if the new Treasury hasn't granted ENGINE_ROLE, sells fail until the admin fixes it
        uint256 id = _open(alice, XAU, XAU_USD, 1000e18);
        Treasury t3 = new Treasury(admin, acf);
        vm.prank(admin);
        engine.setTreasury(t3);
        _skipHoldTime();
        (TradingEngine.CloseQuote memory q, bytes memory sig) = _quoteClose(alice, id, XAU_USD);
        TradingEngine.SignedPrice[] memory px = _px(XAU, XAU_USD);
        vm.prank(alice);
        vm.expectPartialRevert(IAccessControl.AccessControlUnauthorizedAccount.selector);
        engine.close(q, sig, px, 0);

        vm.prank(admin);
        engine.setTreasury(treasury); // switch back (or grant the role on t3): selling works again
        vm.prank(alice);
        assertGt(engine.close(q, sig, px, 0), 0);
    }
}
