// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {BaseTest} from "./Base.t.sol";
import {TradingEngine} from "../src/TradingEngine.sol";

/// @dev Nobody can set prices: every execution needs reports from a majority of independent
///      price signers, and the backend's quote must equal their median. These tests play a
///      trader or backend that tampers with reports, and a compromised signer.
contract PriceSignersTest is BaseTest {
    /// @dev The quote is for `quoted`; pass reports whose median equals it unless testing a mismatch.
    function _openWithAt(TradingEngine.SignedPrice[] memory px, uint256 quoted) internal returns (uint256) {
        (TradingEngine.OpenQuote memory q, bytes memory sig) = _quoteOpen(alice, XAU, 1000e18, quoted);
        vm.prank(alice);
        return engine.open(q, sig, px, type(uint256).max);
    }

    function _openWith(TradingEngine.SignedPrice[] memory px) internal returns (uint256) {
        return _openWithAt(px, engine.verifyPrices(XAU, px));
    }

    function _expectOpenRevert(TradingEngine.SignedPrice[] memory px, bytes memory err) internal {
        (TradingEngine.OpenQuote memory q, bytes memory sig) = _quoteOpen(alice, XAU, 1000e18, XAU_USD);
        vm.prank(alice);
        vm.expectRevert(err);
        engine.open(q, sig, px, type(uint256).max);
    }

    function _expectOpenPartialRevert(TradingEngine.SignedPrice[] memory px, bytes4 err) internal {
        (TradingEngine.OpenQuote memory q, bytes memory sig) = _quoteOpen(alice, XAU, 1000e18, XAU_USD);
        vm.prank(alice);
        vm.expectPartialRevert(err);
        engine.open(q, sig, px, type(uint256).max);
    }

    function _two(TradingEngine.SignedPrice memory a, TradingEngine.SignedPrice memory b)
        internal
        pure
        returns (TradingEngine.SignedPrice[] memory px)
    {
        px = new TradingEngine.SignedPrice[](2);
        px[0] = a;
        px[1] = b;
    }

    function _rep(uint256 i, uint256 usd) internal view returns (TradingEngine.SignedPrice memory) {
        return _report(engine, signerPks[i], XAU, usd, _now());
    }

    // ───────────── happy paths ─────────────

    function test_twoAgreeingReports_executesAtTheirMedian() public {
        uint256 id = _openWith(_two(_rep(0, 4000e18), _rep(2, 4002e18)));
        assertEq(engine.getTrade(id).entryUsd, 4001e18);
    }

    function test_threeReports_usesMiddleOne() public {
        TradingEngine.SignedPrice[] memory px = new TradingEngine.SignedPrice[](3);
        px[0] = _rep(0, 4001e18);
        px[1] = _rep(1, 4000e18);
        px[2] = _rep(2, 4005e18);
        uint256 id = _openWith(px);
        assertEq(engine.getTrade(id).entryUsd, 4001e18);
    }

    function test_reportUpToMaxAgeAccepted() public {
        uint256 at = _now();
        vm.warp(at + 60);
        _openWith(_two(_report(engine, signerPks[0], XAU, XAU_USD, at), _report(engine, signerPks[1], XAU, XAU_USD, at)));
    }

    // ───────────── a trader or backend tampering with reports ─────────────

    function test_withoutReports_reverts() public {
        _expectOpenRevert(
            new TradingEngine.SignedPrice[](0),
            abi.encodeWithSelector(TradingEngine.NotEnoughPriceReports.selector, 0, 2)
        );
    }

    function test_singleReport_belowThreshold_reverts() public {
        TradingEngine.SignedPrice[] memory px = new TradingEngine.SignedPrice[](1);
        px[0] = _rep(0, XAU_USD);
        _expectOpenRevert(px, abi.encodeWithSelector(TradingEngine.NotEnoughPriceReports.selector, 1, 2));
    }

    function test_selfSignedPrice_reverts() public {
        (address fake, uint256 fakePk) = makeAddrAndKey("attacker");
        TradingEngine.SignedPrice memory a = _report(engine, fakePk, XAU, 9000e18, _now());
        TradingEngine.SignedPrice memory b = _rep(0, 9000e18);
        // whichever sorts first, the attacker's key is not a registered signer
        TradingEngine.SignedPrice[] memory px = fake < signerAddrs[0] ? _two(a, b) : _two(b, a);
        _expectOpenRevert(px, abi.encodeWithSelector(TradingEngine.UnknownPriceSigner.selector, fake));
    }

    function test_editedPrice_breaksSignature() public {
        TradingEngine.SignedPrice memory a = _rep(0, XAU_USD);
        TradingEngine.SignedPrice memory b = _rep(1, XAU_USD);
        b.usdPrice = 9000e18; // someone rewrites a genuine report
        _expectOpenPartialRevert(_two(a, b), TradingEngine.UnknownPriceSigner.selector);
    }

    function test_sameSignerTwice_reverts() public {
        _expectOpenRevert(
            _two(_rep(0, XAU_USD), _rep(0, XAU_USD)), abi.encodeWithSelector(TradingEngine.PriceSignersNotSorted.selector, 1)
        );
    }

    function test_unsortedReports_revert() public {
        _expectOpenRevert(
            _two(_rep(1, XAU_USD), _rep(0, XAU_USD)), abi.encodeWithSelector(TradingEngine.PriceSignersNotSorted.selector, 1)
        );
    }

    function test_reportForOtherAsset_rejected() public {
        TradingEngine.SignedPrice memory a = _report(engine, signerPks[0], XAG, 50e18, _now());
        TradingEngine.SignedPrice memory b = _report(engine, signerPks[1], XAG, 50e18, _now());
        _expectOpenPartialRevert(_two(a, b), TradingEngine.UnknownPriceSigner.selector);
    }

    function test_reportForOtherDeployment_rejected() public {
        TradingEngine other = _newEngine(treasury);
        TradingEngine.SignedPrice memory a = _report(other, signerPks[0], XAU, XAU_USD, _now());
        TradingEngine.SignedPrice memory b = _report(other, signerPks[1], XAU, XAU_USD, _now());
        _expectOpenPartialRevert(_two(a, b), TradingEngine.UnknownPriceSigner.selector);
    }

    function test_cherryPickedFavourableReport_needsMatchingQuote() public {
        // a trader has an old, cheaper set of reports and a fresh quote at the current price:
        // the quote and the reports must name the same price
        TradingEngine.SignedPrice[] memory cheap = _two(_rep(0, 3990e18), _rep(1, 3990e18));
        (TradingEngine.OpenQuote memory q, bytes memory sig) = _quoteOpen(alice, XAU, 1000e18, XAU_USD);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(TradingEngine.QuotePriceMismatch.selector, XAU_USD, 3990e18));
        engine.open(q, sig, cheap, type(uint256).max);
    }

    function test_staleReport_replay_reverts() public {
        uint256 at = _now();
        TradingEngine.SignedPrice[] memory old =
            _two(_report(engine, signerPks[0], XAU, XAU_USD, at), _report(engine, signerPks[1], XAU, XAU_USD, at));
        vm.warp(at + 61);
        _expectOpenRevert(old, abi.encodeWithSelector(TradingEngine.PriceReportStale.selector, at, 60));
    }

    function test_futureReport_reverts() public {
        // dated further ahead than the report age (60 s): a report that would never expire
        uint256 at = _now() + 61;
        _expectOpenRevert(
            _two(_report(engine, signerPks[0], XAU, XAU_USD, at), _report(engine, signerPks[1], XAU, XAU_USD, at)),
            abi.encodeWithSelector(TradingEngine.PriceReportFromFuture.selector, at)
        );
    }

    // ───────────── a compromised signer ─────────────

    function test_oneBadSignerPlusHonest_disagree_reverts() public {
        // 0.25% spread allowed; 4000 vs 4011 is 0.275%
        _expectOpenRevert(
            _two(_rep(0, 4000e18), _rep(1, 4011e18)),
            abi.encodeWithSelector(TradingEngine.PriceReportsDisagree.selector, 4000e18, 4011e18)
        );
    }

    function test_oneBadSignerAmongThree_cannotMoveMedianFar() public {
        // a bad signer can only push within the spread limit, and the median ignores it
        TradingEngine.SignedPrice[] memory px = new TradingEngine.SignedPrice[](3);
        px[0] = _rep(0, 4000e18);
        px[1] = _rep(1, 4010e18); // attacker, at the edge of the 0.25% band
        px[2] = _rep(2, 4000e18);
        uint256 id = _openWith(px);
        assertEq(engine.getTrade(id).entryUsd, 4000e18);
    }

    function test_outlierIncluded_contractRejectsEvenIfBackendForgetsToDropIt() public {
        TradingEngine.SignedPrice[] memory px = new TradingEngine.SignedPrice[](3);
        px[0] = _rep(0, 4000e18);
        px[1] = _rep(1, 4500e18);
        px[2] = _rep(2, 4002e18);
        _expectOpenRevert(px, abi.encodeWithSelector(TradingEngine.PriceReportsDisagree.selector, 4000e18, 4500e18));
    }

    function test_exactlyAtSpreadLimit_accepted() public {
        uint256 id = _openWith(_two(_rep(0, 4000e18), _rep(1, 4010e18))); // exactly 0.25%
        assertEq(engine.getTrade(id).entryUsd, 4005e18);
    }

    function test_removedSigner_rejected() public {
        address[] memory next = new address[](3);
        (next[0],) = makeAddrAndKey("new-signer-a");
        next[1] = signerAddrs[1];
        next[2] = signerAddrs[2];
        vm.prank(admin);
        engine.setPriceSigners(next, 2);
        assertFalse(engine.isPriceSigner(signerAddrs[0]));
        _expectOpenRevert(
            _two(_rep(0, XAU_USD), _rep(1, XAU_USD)),
            abi.encodeWithSelector(TradingEngine.UnknownPriceSigner.selector, signerAddrs[0])
        );
        _openWith(_two(_rep(1, XAU_USD), _rep(2, XAU_USD)));
    }

    function test_close_needsReportsToo() public {
        uint256 id = _open(alice, XAU, XAU_USD, 1000e18);
        _skipHoldTime();
        (TradingEngine.CloseQuote memory q, bytes memory sig) = _quoteClose(alice, id, 8000e18);
        TradingEngine.SignedPrice[] memory px = new TradingEngine.SignedPrice[](1);
        px[0] = _rep(0, 8000e18);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(TradingEngine.NotEnoughPriceReports.selector, 1, 2));
        engine.close(q, sig, px, 0);
    }

    // ───────────── admin ─────────────

    function test_setPriceSigners_requiresMajority() public {
        address[] memory s = _signerList();
        vm.startPrank(admin);
        vm.expectPartialRevert(TradingEngine.InvalidSignerSet.selector);
        engine.setPriceSigners(s, 1); // 1 of 3 is not a majority
        vm.expectPartialRevert(TradingEngine.InvalidSignerSet.selector);
        engine.setPriceSigners(s, 4);
        engine.setPriceSigners(s, 3);
        vm.stopPrank();
    }

    function test_setPriceSigners_rejectsDuplicatesAndZero() public {
        address[] memory s = _signerList();
        s[2] = s[0];
        vm.prank(admin);
        vm.expectPartialRevert(TradingEngine.DuplicateAddress.selector);
        engine.setPriceSigners(s, 2);
        s[2] = address(0);
        vm.prank(admin);
        vm.expectPartialRevert(TradingEngine.ZeroAddress.selector);
        engine.setPriceSigners(s, 2);
    }

    function test_setPriceSigners_onlyAdmin() public {
        address[] memory s = _signerList();
        bytes32 role = engine.DEFAULT_ADMIN_ROLE();
        vm.prank(quoteSigner);
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, quoteSigner, role)
        );
        engine.setPriceSigners(s, 2);
    }

    function test_setOracleParams_bounds() public {
        vm.startPrank(admin);
        vm.expectRevert(abi.encodeWithSelector(TradingEngine.ReportAgeOutOfRange.selector, 4, 5, 600));
        engine.setOracleParams(4, 25);
        vm.expectRevert(abi.encodeWithSelector(TradingEngine.SpreadOutOfRange.selector, 501, 500));
        engine.setOracleParams(60, 501);
        engine.setOracleParams(30, 10);
        vm.stopPrank();
        (, uint32 age, uint16 spread,) = engine.oracle();
        assertEq(age, 30);
        assertEq(spread, 10);
    }

    function test_noSignersConfigured_blocksTrading() public {
        TradingEngine fresh = _newEngine(treasury);
        vm.expectRevert(abi.encodeWithSelector(TradingEngine.NotEnoughPriceReports.selector, 2, 0));
        fresh.verifyPrices(XAU, _pxOf(fresh, XAU, XAU_USD));
    }
}
