// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {BaseTest} from "./Base.t.sol";
import {MockAcfPriceSource} from "../src/mocks/MockAcfPriceSource.sol";
import {TradingEngine} from "../src/TradingEngine.sol";

/// @dev Exactly two backend quote keys, set in the constructor (slot 0 = e.g. AWS KMS, slot 1 = e.g.
///      GCP KMS). A quote signed by either is accepted, so losing one cloud doesn't stop trading.
///      Only the admin can replace a key, one slot at a time.
contract QuoteSignersTest is BaseTest {
    function _openSignedBy(uint256 pk, address trader, uint256 acfIn) internal returns (uint256) {
        TradingEngine.OpenQuote memory q =
            TradingEngine.OpenQuote(trader, XAU, acfIn, 1, XAU_USD, ++nonceCounter, _now() + 20);
        bytes memory sig = _sign(pk, engine.hashOpenQuote(q));
        TradingEngine.SignedPrice[] memory px = _px(XAU, XAU_USD);
        vm.prank(trader);
        return engine.open(q, sig, px, type(uint256).max);
    }

    function _expectOpenRejected(uint256 pk, address signer) internal {
        TradingEngine.OpenQuote memory q =
            TradingEngine.OpenQuote(alice, XAU, 100e18, 1, XAU_USD, ++nonceCounter, _now() + 20);
        bytes memory sig = _sign(pk, engine.hashOpenQuote(q));
        TradingEngine.SignedPrice[] memory px = _px(XAU, XAU_USD);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(TradingEngine.InvalidQuoteSigner.selector, signer));
        engine.open(q, sig, px, type(uint256).max);
    }

    function _deploy(address a, address b) internal returns (TradingEngine) {
        return new TradingEngine(
            admin,
            acf,
            treasury,
            [a, b],
            [liquidator, liquidator2],
            TradingEngine.AcfPriceSource(address(acfPrice), MockAcfPriceSource.priceE18.selector, 18),
            [uint256(0.01e18), 1000e18],
            defaultParams(),
            defaultLeverage()
        );
    }

    // ───────────── constructor ─────────────

    function test_constructor_setsBothKeys() public view {
        assertTrue(engine.isQuoteSigner(quoteSigner));
        assertTrue(engine.isQuoteSigner(quoteSigner2));
        assertFalse(engine.isQuoteSigner(alice));
        assertFalse(engine.isQuoteSigner(address(0)));
    }

    function test_constructor_rejectsZeroKey() public {
        vm.expectPartialRevert(TradingEngine.ZeroAddress.selector);
        _deploy(address(0), quoteSigner2);
        vm.expectPartialRevert(TradingEngine.ZeroAddress.selector);
        _deploy(quoteSigner, address(0));
    }

    function test_constructor_rejectsSameKeyTwice() public {
        vm.expectPartialRevert(TradingEngine.DuplicateAddress.selector);
        _deploy(quoteSigner, quoteSigner); // two slots must be two different keys
    }

    // ───────────── either key works ─────────────

    function test_quoteFromEitherKey_accepted() public {
        uint256 a = _openSignedBy(quoteSignerPk, alice, 100e18);
        uint256 b = _openSignedBy(quoteSigner2Pk, bob, 200e18);
        assertEq(engine.getTrade(a).owner, alice);
        assertEq(engine.getTrade(b).owner, bob);
    }

    function test_openOnOneCloud_closeOnTheOther() public {
        uint256 id = _openSignedBy(quoteSignerPk, alice, 1000e18);
        _skipHoldTime();
        TradingEngine.CloseQuote memory q = TradingEngine.CloseQuote(alice, id, XAU_USD, ++nonceCounter, _now() + 20);
        bytes memory sig = _sign(quoteSigner2Pk, engine.hashCloseQuote(q));
        TradingEngine.SignedPrice[] memory px = _px(XAU, XAU_USD);
        vm.prank(alice);
        assertGt(engine.close(q, sig, px, 0), 0);
    }

    function test_otherKey_rejected() public {
        (address stranger, uint256 strangerPk) = makeAddrAndKey("stranger");
        _expectOpenRejected(strangerPk, stranger);
    }

    // ───────────── replacing a lost or leaked key ─────────────

    function test_lostKeyReplaced_otherKeepsWorking_noRedeploy() public {
        (address newKey, uint256 newPk) = makeAddrAndKey("new-aws-key");
        vm.expectEmit(true, false, false, true);
        emit TradingEngine.QuoteSignerUpdated(0, quoteSigner, newKey);
        vm.prank(admin);
        engine.setQuoteSigner(0, newKey);

        _expectOpenRejected(quoteSignerPk, quoteSigner); // old key: rejected at once
        _openSignedBy(newPk, alice, 100e18); // new key works
        _openSignedBy(quoteSigner2Pk, bob, 100e18); // slot 1 was never affected
        assertFalse(engine.isQuoteSigner(quoteSigner));
        assertTrue(engine.isQuoteSigner(newKey));
    }

    function test_oneCloudDown_noAdminActionNeeded() public {
        // slot 0's cloud is simply unreachable: quotes from slot 1 keep trading
        _openSignedBy(quoteSigner2Pk, alice, 100e18);
        _openSignedBy(quoteSigner2Pk, bob, 100e18);
    }

    function test_setQuoteSigner_onlyAdmin() public {
        bytes32 adminRole = engine.DEFAULT_ADMIN_ROLE();
        address[3] memory callers = [quoteSigner, quoteSigner2, alice];
        for (uint256 i; i < 3; ++i) {
            vm.prank(callers[i]); // not even a quote key can change the keys
            vm.expectRevert(
                abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, callers[i], adminRole)
            );
            engine.setQuoteSigner(0, callers[i]);
        }
    }

    function test_setQuoteSigner_rejectsZeroDuplicateAndBadSlot() public {
        vm.startPrank(admin);
        vm.expectRevert(TradingEngine.ZeroAddress.selector);
        engine.setQuoteSigner(0, address(0));
        vm.expectRevert(abi.encodeWithSelector(TradingEngine.DuplicateAddress.selector, quoteSigner2));
        engine.setQuoteSigner(0, quoteSigner2); // both slots the same key = no backup
        vm.expectRevert(abi.encodeWithSelector(TradingEngine.InvalidSlot.selector, 2));
        engine.setQuoteSigner(2, makeAddr("x")); // only two slots exist
        vm.stopPrank();
    }

    function test_bothKeysReplaced_oldOnesDead() public {
        (address a, uint256 aPk) = makeAddrAndKey("new-a");
        (address b,) = makeAddrAndKey("new-b");
        vm.startPrank(admin);
        engine.setQuoteSigner(0, a);
        engine.setQuoteSigner(1, b);
        vm.stopPrank();
        _expectOpenRejected(quoteSignerPk, quoteSigner);
        _expectOpenRejected(quoteSigner2Pk, quoteSigner2);
        _openSignedBy(aPk, alice, 100e18);
    }

    function test_quoteSigners_getterShowsBothSlots() public {
        (address s0, address s1) = engine.quoteSigners();
        assertEq(s0, quoteSigner);
        assertEq(s1, quoteSigner2);

        address replacement = makeAddr("new-gcp-key");
        vm.prank(admin);
        engine.setQuoteSigner(1, replacement);
        (s0, s1) = engine.quoteSigners();
        assertEq(s0, quoteSigner); // slot 0 untouched
        assertEq(s1, replacement);
    }

    function test_quoteSigners_readableByAnyone() public {
        vm.prank(alice); // a plain view: no permission needed, nothing secret in it
        (address s0,) = engine.quoteSigners();
        assertEq(s0, quoteSigner);
    }
}
