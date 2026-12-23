// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {BaseTest} from "./Base.t.sol";
import {Treasury} from "../src/Treasury.sol";
import {MockAcfPriceSource} from "../src/mocks/MockAcfPriceSource.sol";
import {TradingEngine} from "../src/TradingEngine.sol";
import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";

contract TradingEngineTest is BaseTest {
    // ═════════════════════════════ open ═════════════════════════════

    function test_open_recordsTradeAndMovesFunds() public {
        uint256 id = _open(alice, XAU, XAU_USD, 1000e18);

        TradingEngine.Trade memory t = engine.getTrade(id);
        assertEq(id, 1);
        assertEq(t.owner, alice);
        assertEq(uint8(t.status), uint8(TradingEngine.Status.Open));
        assertEq(t.acfIn, 1000e18);
        assertEq(t.entryUsd, 4000e18);
        assertEq(t.units, 0.24975e18); // (1000 - 0.1% fee) / 4000

        assertEq(acf.balanceOf(alice), 100_000e18 - 1000e18); // only the stake, no ACF gas fee
        assertEq(treasury.balance(), TREASURY_FUND + 1000e18);
        assertEq(engine.openInterest(XAU), 1000e18);
        assertEq(acf.balanceOf(quoteSigner), 0); // the backend key never touches funds
    }

    function test_open_emitsEvent() public {
        (TradingEngine.OpenQuote memory q, bytes memory sig) = _quoteOpen(alice, XAU, 1000e18, XAU_USD);
        TradingEngine.SignedPrice[] memory px = _px(XAU, XAU_USD);
        vm.expectEmit(true, true, true, true);
        emit TradingEngine.TradeOpened(1, alice, XAU, 1000e18, 1, 0.24975e18, 4000e18, 1e18, 1e18, 999e18, 0, q.nonce);
        vm.prank(alice);
        engine.open(q, sig, px, type(uint256).max);
    }

    function test_open_recordsTheTradeInUsd() public {
        acfPrice.setPrice(1.05e8); // ACF at $1.05 when the trade opens
        uint256 id = _open(alice, XAU, XAU_USD, 1000e18);
        TradingEngine.Trade memory t = engine.getTrade(id);
        assertEq(t.entryUsd, 4000e18); // gold's USD price
        assertEq(t.marginUsd, 1048.95e18); // 999 ACF x $1.05
        assertEq(t.units, 0.2622375e18); // $1048.95 / $4000
    }

    // ───── only through the backend, only by the trader ─────

    function test_open_revert_explorerCallWithoutBackendQuote() public {
        // alice calls the contract directly (e.g. from the explorer) with a quote she signed herself
        TradingEngine.OpenQuote memory q = TradingEngine.OpenQuote(alice, XAU, 1000e18, 1, XAU_USD, 1, _now() + 20);
        bytes memory sig = _sign(alicePk, engine.hashOpenQuote(q));
        TradingEngine.SignedPrice[] memory px = _px(XAU, XAU_USD);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(TradingEngine.InvalidQuoteSigner.selector, alice));
        engine.open(q, sig, px, type(uint256).max);
    }

    function test_open_revert_someoneElsesQuote() public {
        // bob replays alice's quote: it would spend alice's ACF, so only alice may send it
        (TradingEngine.OpenQuote memory q, bytes memory sig) = _quoteOpen(alice, XAU, 1000e18, XAU_USD);
        TradingEngine.SignedPrice[] memory px = _px(XAU, XAU_USD);
        vm.prank(bob);
        vm.expectPartialRevert(TradingEngine.NotQuotedTrader.selector);
        engine.open(q, sig, px, type(uint256).max);
    }

    function test_open_revert_editedQuote() public {
        (TradingEngine.OpenQuote memory q, bytes memory sig) = _quoteOpen(alice, XAU, 100e18, XAU_USD);
        q.acfIn = 10_000e18; // trade more than quoted
        TradingEngine.SignedPrice[] memory px = _px(XAU, XAU_USD);
        vm.prank(alice);
        vm.expectPartialRevert(TradingEngine.InvalidQuoteSigner.selector);
        engine.open(q, sig, px, type(uint256).max);
    }

    function test_open_revert_quotedPriceNotTheReportedMedian() public {
        // a quote at a price the price signers did not report (bug or compromised backend key)
        (TradingEngine.OpenQuote memory q, bytes memory sig) = _quoteOpen(alice, XAU, 1000e18, 3900e18);
        TradingEngine.SignedPrice[] memory px = _px(XAU, XAU_USD);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(TradingEngine.QuotePriceMismatch.selector, 3900e18, XAU_USD));
        engine.open(q, sig, px, type(uint256).max);
    }

    function test_open_revert_replacedQuoteSigner() public {
        (TradingEngine.OpenQuote memory q, bytes memory sig) = _quoteOpen(alice, XAU, 1000e18, XAU_USD);
        vm.prank(admin);
        engine.setQuoteSigner(0, makeAddr("new-key")); // e.g. backend key leaked: replaced
        TradingEngine.SignedPrice[] memory px = _px(XAU, XAU_USD);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(TradingEngine.InvalidQuoteSigner.selector, quoteSigner));
        engine.open(q, sig, px, type(uint256).max);
    }

    function test_open_revert_replay() public {
        (TradingEngine.OpenQuote memory q, bytes memory sig) = _quoteOpen(alice, XAU, 1000e18, XAU_USD);
        TradingEngine.SignedPrice[] memory px = _px(XAU, XAU_USD);
        vm.startPrank(alice);
        engine.open(q, sig, px, type(uint256).max);
        vm.expectPartialRevert(TradingEngine.NonceAlreadyUsed.selector);
        engine.open(q, sig, px, type(uint256).max);
        vm.stopPrank();
    }

    function test_open_revert_cancelledNonce() public {
        (TradingEngine.OpenQuote memory q, bytes memory sig) = _quoteOpen(alice, XAU, 1000e18, XAU_USD);
        TradingEngine.SignedPrice[] memory px = _px(XAU, XAU_USD);
        vm.startPrank(alice);
        engine.cancelNonce(q.nonce);
        vm.expectPartialRevert(TradingEngine.NonceAlreadyUsed.selector);
        engine.open(q, sig, px, type(uint256).max);
        vm.stopPrank();
    }

    function test_open_revert_otherChain() public {
        (TradingEngine.OpenQuote memory q, bytes memory sig) = _quoteOpen(alice, XAU, 1000e18, XAU_USD);
        TradingEngine.SignedPrice[] memory px = _px(XAU, XAU_USD);
        vm.chainId(1);
        vm.prank(alice);
        vm.expectPartialRevert(TradingEngine.InvalidQuoteSigner.selector);
        engine.open(q, sig, px, type(uint256).max);
    }

    function test_open_revert_slippage_acfPriceMovedAfterQuote() public {
        (TradingEngine.OpenQuote memory q, bytes memory sig) = _quoteOpen(alice, XAU, 1000e18, XAU_USD);
        TradingEngine.SignedPrice[] memory px = _px(XAU, XAU_USD);
        acfPrice.setPrice(0.99e8); // ACF -1% -> gold costs more ACF than when quoted
        vm.prank(alice);
        vm.expectPartialRevert(TradingEngine.EntryPriceAboveLimit.selector);
        engine.open(q, sig, px, 4000e18);
    }

    function test_open_revert_deadline() public {
        (TradingEngine.OpenQuote memory q, bytes memory sig) = _quoteOpen(alice, XAU, 1000e18, XAU_USD);
        vm.warp(_now() + 21); // the user held the quote too long
        TradingEngine.SignedPrice[] memory px = _px(XAU, XAU_USD);
        vm.prank(alice);
        vm.expectPartialRevert(TradingEngine.QuoteExpired.selector);
        engine.open(q, sig, px, type(uint256).max);
    }

    function test_open_anySize_noMinimumOrMaximum() public {
        uint256 small = _open(alice, XAU, XAU_USD, 0.5e18); // below the old 1 ACF minimum
        uint256 big = _open(bob, XAU, XAU_USD, 50_000e18); // above the old 10,000 ACF maximum
        assertEq(engine.getTrade(small).acfIn, 0.5e18);
        assertEq(engine.getTrade(big).acfIn, 50_000e18);
    }

    function test_open_revert_tooSmallToBuyAnyUnits() public {
        // 1000 wei of ACF buys 0 units of a $4000 asset: refused instead of taking the stake for nothing
        (TradingEngine.OpenQuote memory q, bytes memory sig) = _quoteOpen(alice, XAU, 1000, XAU_USD);
        TradingEngine.SignedPrice[] memory px = _px(XAU, XAU_USD);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(TradingEngine.TradeTooSmall.selector, 1000));
        engine.open(q, sig, px, type(uint256).max);

        (q, sig) = _quoteOpen(alice, XAU, 0, XAU_USD);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(TradingEngine.TradeTooSmall.selector, 0));
        engine.open(q, sig, px, type(uint256).max);
    }

    function test_open_revert_assetNotTradable() public {
        bytes32 eur = bytes32("EUR");
        (TradingEngine.OpenQuote memory q, bytes memory sig) = _quoteOpen(alice, eur, 100e18, 1.1e18);
        TradingEngine.SignedPrice[] memory px = _px(eur, 1.1e18);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(TradingEngine.AssetNotTradable.selector, eur));
        engine.open(q, sig, px, type(uint256).max);
    }

    function test_openInterest_trackedButNotLimited() public {
        _open(alice, XAU, XAU_USD, 60_000e18);
        _open(bob, XAU, XAU_USD, 60_000e18); // 120,000 total: above the old 100,000 limit
        assertEq(engine.openInterest(XAU), 120_000e18);
    }

    // ═════════════════════════════ listing assets ════════════════════

    function test_listAsset_thenTradable() public {
        bytes32 eur = bytes32("EUR");
        assertFalse(engine.isTradable(eur));
        vm.expectEmit(true, false, false, true);
        emit TradingEngine.AssetTradableSet(eur, true);
        vm.prank(admin);
        engine.setAssetTradable(_ids(eur), true);
        assertTrue(engine.isTradable(eur));
        _open(alice, eur, 1.1e18, 100e18);
    }

    function test_delist_stopsBuys_butOpenTradesCanSell() public {
        uint256 id = _open(alice, XAU, XAU_USD, 1000e18);
        vm.prank(admin);
        engine.setAssetTradable(_ids(XAU), false);

        (TradingEngine.OpenQuote memory q, bytes memory sig) = _quoteOpen(bob, XAU, 100e18, XAU_USD);
        TradingEngine.SignedPrice[] memory px = _px(XAU, XAU_USD);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(TradingEngine.AssetNotTradable.selector, XAU));
        engine.open(q, sig, px, type(uint256).max);

        _skipHoldTime();
        assertGt(_close(alice, id, XAU_USD), 0);
    }

    function test_listAsset_onlyAdmin_andNoZeroId() public {
        bytes32 adminRole = engine.DEFAULT_ADMIN_ROLE();
        bytes32[] memory ids = _ids(bytes32("BTC"));
        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, alice, adminRole)
        );
        engine.setAssetTradable(ids, true);
        vm.prank(admin);
        vm.expectPartialRevert(TradingEngine.ZeroAssetId.selector);
        engine.setAssetTradable(_ids(bytes32(0)), true);
    }

    function test_open_worksWithEmptyTreasury_noLocking() public {
        Treasury t2 = new Treasury(admin, acf);
        TradingEngine e2 = _newEngine(t2);
        vm.startPrank(admin);
        t2.grantRole(t2.ENGINE_ROLE(), address(e2));
        e2.setAssetTradable(_ids(XAU), true);
        e2.setPriceSigners(_signerList(), 2);
        vm.stopPrank();
        vm.prank(alice);
        acf.approve(address(e2), type(uint256).max);

        (TradingEngine.OpenQuote memory q, bytes memory sig) = _quoteOpenOn(e2, alice, XAU, 1000e18, XAU_USD);
        TradingEngine.SignedPrice[] memory px = _pxOf(e2, XAU, XAU_USD);
        vm.prank(alice);
        uint256 id = e2.open(q, sig, px, type(uint256).max);
        assertEq(t2.balance(), 1000e18); // only the stake; nothing reserved

        // gold +125%: payout 2245.50 ACF - more than the Treasury's 1000 -> sell reverts
        _skipHoldTime();
        (TradingEngine.CloseQuote memory c, bytes memory csig) = _quoteCloseOn(e2, alice, id, 9000e18);
        px = _pxOf(e2, XAU, 9000e18);
        vm.prank(alice);
        vm.expectPartialRevert(Treasury.InsufficientTreasuryBalance.selector);
        e2.close(c, csig, px, 0);

        // admin tops up, the same sell now goes through
        acf.mint(admin, 5000e18);
        vm.startPrank(admin);
        acf.approve(address(t2), 5000e18);
        t2.fund(5000e18);
        vm.stopPrank();
        vm.prank(alice);
        uint256 payout = e2.close(c, csig, px, 0);
        assertEq(payout, 2245.50225e18); // 0.24975 oz x 9000 - 0.1% close fee, no cap
    }

    function test_open_revert_whenPaused() public {
        vm.prank(admin);
        engine.pause();
        (TradingEngine.OpenQuote memory q, bytes memory sig) = _quoteOpen(alice, XAU, 1000e18, XAU_USD);
        TradingEngine.SignedPrice[] memory px = _px(XAU, XAU_USD);
        vm.prank(alice);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        engine.open(q, sig, px, type(uint256).max);
    }

    function test_open_smartContractWallet() public {
        // a contract wallet (Safe, smart account) trades as msg.sender, no ERC-1271 needed
        SmartWallet w = new SmartWallet();
        _fundUserAs(address(w));
        (TradingEngine.OpenQuote memory q, bytes memory sig) = _quoteOpen(address(w), XAU, 1000e18, XAU_USD);
        TradingEngine.SignedPrice[] memory px = _px(XAU, XAU_USD);
        uint256 id = w.openOn(engine, q, sig, px);
        assertEq(engine.getTrade(id).owner, address(w));
    }

    function _fundUserAs(address w) internal {
        acf.mint(w, 10_000e18);
        vm.prank(w);
        acf.approve(address(engine), type(uint256).max);
    }

    // ═════════════════════════════ price sanity ═════════════════════

    function test_price_noJumpGuard_anyMoveAccepted() public {
        // the 5% price-jump guard was removed: big real moves no longer block trading
        _open(alice, XAU, XAU_USD, 1000e18);
        _open(bob, XAU, 4800e18, 100e18); // +20% a moment later
        _open(bob, XAU, 2000e18, 100e18); // then -58%
        assertEq(engine.getUserTradeCount(bob), 2);
    }

    function test_price_revert_zero() public {
        (TradingEngine.OpenQuote memory q, bytes memory sig) = _quoteOpen(alice, XAU, 1000e18, 0);
        TradingEngine.SignedPrice[] memory px = _px(XAU, 0);
        vm.prank(alice);
        vm.expectRevert(TradingEngine.ZeroPrice.selector);
        engine.open(q, sig, px, type(uint256).max);
    }

    // ═════════════════════════════ ACF price source ═══════════════

    function test_acfPrice_readLiveFromSource() public {
        assertEq(engine.acfUsdPrice(), 1e18);
        acfPrice.setPrice(2.5e8);
        assertEq(engine.acfUsdPrice(), 2.5e18); // 8 decimals scaled to 18
        assertEq(engine.toAcfPrice(4000e18), 1600e18);
    }

    function test_acfPrice_outOfBounds_stopsTrading() public {
        acfPrice.setPrice(0.001e8); // below the $0.01 floor
        (TradingEngine.OpenQuote memory q, bytes memory sig) = _quoteOpen(alice, XAU, 1000e18, XAU_USD);
        TradingEngine.SignedPrice[] memory px = _px(XAU, XAU_USD);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(TradingEngine.AcfPriceOutOfBounds.selector, 0.001e18, 0.01e18, 1000e18));
        engine.open(q, sig, px, type(uint256).max);
        acfPrice.setPrice(0);
        vm.expectRevert(abi.encodeWithSelector(TradingEngine.AcfPriceOutOfBounds.selector, 0, 0.01e18, 1000e18));
        engine.acfUsdPrice();
    }

    function test_acfPrice_brokenSource_stopsTrading() public {
        vm.prank(admin);
        vm.expectPartialRevert(TradingEngine.NotAContract.selector);
        engine.setAcfPriceSource(makeAddr("not-a-contract"), bytes4(0x12345678), 8);
        vm.prank(admin);
        vm.expectPartialRevert(TradingEngine.AcfPriceUnavailable.selector); // wrong function on a real contract
        engine.setAcfPriceSource(address(acf), bytes4(keccak256("nope()")), 8);
    }

    function test_acfPrice_onlyAdminCanChangeSource() public {
        bytes32 role = engine.DEFAULT_ADMIN_ROLE();
        vm.prank(quoteSigner);
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, quoteSigner, role)
        );
        engine.setAcfPriceSource(address(acfPrice), MockAcfPriceSource.getPrice.selector, 8);
        vm.prank(quoteSigner);
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, quoteSigner, role)
        );
        engine.setAcfPriceBounds(1, 2);
    }

    function test_acfPrice_otherDecimals() public {
        MockAcfPriceSource src = new MockAcfPriceSource(); // returns 1e8
        vm.prank(admin);
        engine.setAcfPriceSource(address(src), MockAcfPriceSource.getPrice.selector, 6);
        assertEq(engine.acfUsdPrice(), 100e18); // 1e8 with 6 decimals = $100
    }

    // ═════════════════════════════ blacklist ════════════════════════

    function _list(address a) internal pure returns (address[] memory l) {
        l = new address[](1);
        l[0] = a;
    }

    function test_blacklist_blocksBuy_evenWithAValidQuote() public {
        (TradingEngine.OpenQuote memory q, bytes memory sig) = _quoteOpen(alice, XAU, 1000e18, XAU_USD);
        vm.prank(admin);
        engine.setBlacklisted(_list(alice), true);
        TradingEngine.SignedPrice[] memory px = _px(XAU, XAU_USD);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(TradingEngine.AccountBlacklisted.selector, alice));
        engine.open(q, sig, px, type(uint256).max);
    }

    function test_blacklist_blocksSellAndRefund_untilRemoved() public {
        uint256 id = _open(alice, XAU, XAU_USD, 1000e18);
        _skipHoldTime();
        vm.startPrank(admin);
        engine.setBlacklisted(_list(alice), true);
        vm.stopPrank();

        (TradingEngine.CloseQuote memory q, bytes memory sig) = _quoteClose(alice, id, XAU_USD);
        TradingEngine.SignedPrice[] memory px = _px(XAU, XAU_USD);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(TradingEngine.AccountBlacklisted.selector, alice));
        engine.close(q, sig, px, 0);

        // removed from the blacklist: the same sell goes through
        vm.prank(admin);
        engine.setBlacklisted(_list(alice), false);
        assertFalse(engine.isBlacklisted(alice));
        vm.prank(alice);
        engine.close(q, sig, px, 0);
    }

    function test_blacklist_onlyAdmin() public {
        bytes32 role = engine.DEFAULT_ADMIN_ROLE();
        vm.prank(quoteSigner);
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, quoteSigner, role)
        );
        engine.setBlacklisted(_list(bob), true);
    }

    function test_blacklist_doesNotAffectOthers() public {
        vm.prank(admin);
        engine.setBlacklisted(_list(alice), true);
        _open(bob, XAU, XAU_USD, 1000e18);
    }

    // ═════════════════════════════ close ════════════════════════════

    function test_close_profit() public {
        uint256 id = _open(alice, XAU, XAU_USD, 1000e18);
        _skipHoldTime();
        uint256 payout = _close(alice, id, 4400e18);

        // gross 1098.9, close fee 1.0989 -> 1097.8011
        assertEq(payout, 1097.8011e18);
        assertEq(acf.balanceOf(alice), 100_000e18 - 1000e18 + payout);
        assertEq(treasury.balance(), TREASURY_FUND + 1000e18 - payout);
        assertEq(engine.openInterest(XAU), 0);

        TradingEngine.Trade memory t = engine.getTrade(id);
        assertEq(uint8(t.status), uint8(TradingEngine.Status.Closed));
        assertEq(t.exitUsd, 4400e18);
        assertEq(t.payout, payout);
    }

    function test_close_loss() public {
        uint256 id = _open(alice, XAU, XAU_USD, 1000e18);
        _skipHoldTime();
        assertEq(_close(alice, id, 3600e18), 898.2009e18); // 899.1 - 0.1% close fee
    }

    function test_close_noPayoutCap() public {
        uint256 id = _open(alice, XAU, XAU_USD, 1000e18);
        _skipHoldTime();
        uint256 payout = _close(alice, id, 12_000e18); // gold x3
        assertEq(payout, 2994.003e18); // 0.24975 x 12000 = 2997, minus 0.1% = 2994.003 (above the old 2x cap)
        assertEq(treasury.balance(), TREASURY_FUND + 1000e18 - 2994.003e18);
    }

    function test_close_tinyPayout() public {
        uint256 id = _open(alice, XAU, XAU_USD, 1e18);
        _skipHoldTime();
        uint256 payout = _close(alice, id, 0.01e18); // position worth ~0.0000025 ACF
        assertLt(payout, 0.00001e18);
    }

    function test_close_emitsEvent() public {
        uint256 id = _open(alice, XAU, XAU_USD, 1000e18);
        _skipHoldTime();
        (TradingEngine.CloseQuote memory q, bytes memory sig) = _quoteClose(alice, id, 4400e18);
        TradingEngine.SignedPrice[] memory px = _px(XAU, 4400e18);
        vm.expectEmit(true, true, true, true);
        emit TradingEngine.TradeClosed(
            id, alice, XAU, 1, 999e18, 4400e18, 1e18, 1097.8011e18, 97.8011e18, 1.0989e18, q.nonce
        ); // leverage 1, margin 999, ACF/USD 1e18
        vm.prank(alice);
        engine.close(q, sig, px, 0);
    }

    function test_close_revert_holdTime() public {
        uint256 id = _open(alice, XAU, XAU_USD, 1000e18);
        uint256 openedAt = _now();
        vm.warp(openedAt + 30);
        (TradingEngine.CloseQuote memory q, bytes memory sig) = _quoteClose(alice, id, XAU_USD);
        TradingEngine.SignedPrice[] memory px = _px(XAU, XAU_USD);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(TradingEngine.HoldTimeNotElapsed.selector, id, openedAt + 60));
        engine.close(q, sig, px, 0);
    }

    function test_close_revert_notOwner() public {
        uint256 id = _open(alice, XAU, XAU_USD, 1000e18);
        _skipHoldTime();
        // a valid quote for bob, but the trade is alice's
        (TradingEngine.CloseQuote memory q, bytes memory sig) = _quoteClose(bob, id, XAU_USD);
        TradingEngine.SignedPrice[] memory px = _px(XAU, XAU_USD);
        vm.prank(bob);
        vm.expectPartialRevert(TradingEngine.NotTradeOwner.selector);
        engine.close(q, sig, px, 0);
    }

    function test_close_revert_someoneElseSendsTheSell() public {
        uint256 id = _open(alice, XAU, XAU_USD, 1000e18);
        _skipHoldTime();
        (TradingEngine.CloseQuote memory q, bytes memory sig) = _quoteClose(alice, id, XAU_USD);
        TradingEngine.SignedPrice[] memory px = _px(XAU, XAU_USD);
        vm.prank(quoteSigner); // not even the backend can sell for alice
        vm.expectPartialRevert(TradingEngine.NotQuotedTrader.selector);
        engine.close(q, sig, px, 0);
    }

    function test_close_revert_quotedPriceNotTheReportedMedian() public {
        uint256 id = _open(alice, XAU, XAU_USD, 1000e18);
        _skipHoldTime();
        (TradingEngine.CloseQuote memory q, bytes memory sig) = _quoteClose(alice, id, 4400e18);
        TradingEngine.SignedPrice[] memory px = _px(XAU, XAU_USD);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(TradingEngine.QuotePriceMismatch.selector, 4400e18, XAU_USD));
        engine.close(q, sig, px, 0);
    }

    function test_close_revert_twice() public {
        uint256 id = _open(alice, XAU, XAU_USD, 1000e18);
        _skipHoldTime();
        _close(alice, id, XAU_USD);
        (TradingEngine.CloseQuote memory q, bytes memory sig) = _quoteClose(alice, id, XAU_USD);
        TradingEngine.SignedPrice[] memory px = _px(XAU, XAU_USD);
        vm.prank(alice);
        vm.expectPartialRevert(TradingEngine.TradeNotOpen.selector);
        engine.close(q, sig, px, 0);
    }

    function test_close_revert_slippage() public {
        uint256 id = _open(alice, XAU, XAU_USD, 1000e18);
        _skipHoldTime();
        (TradingEngine.CloseQuote memory q, bytes memory sig) = _quoteClose(alice, id, 3600e18);
        TradingEngine.SignedPrice[] memory px = _px(XAU, 3600e18);
        vm.prank(alice);
        vm.expectPartialRevert(TradingEngine.PayoutBelowMinimum.selector);
        engine.close(q, sig, px, 950e18); // below the user's own minimum
    }

    function test_close_allowedAfterDelist() public {
        uint256 id = _open(alice, XAU, XAU_USD, 1000e18);
        vm.prank(admin);
        engine.setAssetTradable(_ids(XAU), false);
        _skipHoldTime();
        _close(alice, id, XAU_USD);
    }

    // ═════════════════════════════ refunds (admin only) ═══════════

    /// @dev Traders cannot refund themselves: the engine has no user refund function at all, so
    ///      nobody can refund their losing trades while keeping the winning ones.
    function test_refund_noUserRefundFunctionExists() public {
        uint256 id = _open(alice, XAU, XAU_USD, 1000e18);
        vm.prank(admin);
        engine.pause();
        vm.prank(alice);
        (bool ok,) = address(engine).call(abi.encodeWithSignature("emergencyRefund(uint256)", id));
        assertFalse(ok);
        assertEq(uint8(engine.getTrade(id).status), uint8(TradingEngine.Status.Open));
    }

    function test_refund_adminRefundsAtBuyPrice_paused() public {
        uint256 id = _open(alice, XAU, XAU_USD, 1000e18);
        vm.prank(admin);
        engine.pause();
        vm.prank(alice); // the trader cannot
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, alice, bytes32(0))
        );
        engine.adminRefund(_tradeIds(id));
        vm.prank(admin);
        (uint256 refunded, uint256 total) = engine.adminRefund(_tradeIds(id));
        assertEq(refunded, 1);
        assertEq(total, 999e18); // stake minus 0.1% open fee
        assertEq(engine.openInterest(XAU), 0);
        assertEq(uint8(engine.getTrade(id).status), uint8(TradingEngine.Status.Closed));
    }

    // ═════════════════════════════ getters ══════════════════════════

    function test_getters_pagination() public {
        for (uint256 i; i < 5; ++i) {
            _open(alice, XAU, XAU_USD, 10e18);
        }
        _open(bob, XAG, 50e18, 10e18);

        assertEq(engine.getUserTradeCount(alice), 5);
        uint256[] memory ids = engine.getUserTradeIds(alice, 1, 3);
        assertEq(ids.length, 3);
        assertEq(ids[0], 2);
        assertEq(ids[2], 4);
        assertEq(engine.getUserTradeIds(alice, 4, 10).length, 1);
        assertEq(engine.getUserTradeIds(alice, 5, 10).length, 0);

        (, TradingEngine.Trade[] memory bt) = engine.getUserTrades(bob, 0, 10);
        assertEq(bt.length, 1);
        assertEq(bt[0].assetId, XAG);
    }

    function test_previewClose() public {
        uint256 id = _open(alice, XAU, XAU_USD, 1000e18);
        Pos memory p = _position(id, 4400e18);
        (uint256 payout, uint256 fee, int256 pnl) = (p.payout, p.closeFee, p.pnl);
        assertEq(payout, 1097.8011e18);
        assertEq(fee, 1.0989e18);
        assertEq(pnl, 97.8011e18);
    }

    // ═════════════════════════════ admin ════════════════════════════

    function test_admin_onlyAdminCanSetParams() public {
        TradingEngine.Params memory p = defaultParams();
        vm.prank(quoteSigner);
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, quoteSigner, bytes32(0))
        );
        engine.setParams(p);
    }

    function test_admin_onlyAdminSetsQuoteSigner() public {
        bytes32 adminRole = engine.DEFAULT_ADMIN_ROLE();
        vm.prank(quoteSigner); // a quote key cannot replace quote keys
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, quoteSigner, adminRole)
        );
        engine.setQuoteSigner(1, alice);
    }

    function test_admin_paramBounds() public {
        TradingEngine.Params memory p = defaultParams();
        p.openFeeBps = 501;
        vm.prank(admin);
        vm.expectPartialRevert(TradingEngine.FeeTooHigh.selector);
        engine.setParams(p);

        p = defaultParams();
        p.closeFeeBps = 501;
        vm.prank(admin);
        vm.expectPartialRevert(TradingEngine.FeeTooHigh.selector);
        engine.setParams(p);

        p = defaultParams();
        p.minHoldTime = 1 days + 1;
        vm.prank(admin);
        vm.expectPartialRevert(TradingEngine.HoldTimeTooLong.selector);
        engine.setParams(p);
    }

    function test_admin_guardianCannotUnpause() public {
        address guardian = makeAddr("guardian");
        vm.startPrank(admin);
        engine.grantRole(engine.GUARDIAN_ROLE(), guardian);
        vm.stopPrank();
        vm.prank(guardian);
        engine.pause();
        bytes32 adminRole = engine.DEFAULT_ADMIN_ROLE();
        vm.prank(guardian);
        vm.expectRevert(abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, guardian, adminRole));
        engine.unpause();
        assertTrue(engine.paused());
    }

    function test_treasury_adminCanWithdrawEverything() public {
        _open(alice, XAU, XAU_USD, 1000e18);
        uint256 bal = treasury.balance();
        vm.prank(admin);
        vm.expectRevert(abi.encodeWithSelector(Treasury.InsufficientTreasuryBalance.selector, bal + 1, bal));
        treasury.withdraw(admin, bal + 1);
        vm.prank(admin);
        treasury.withdraw(admin, bal); // no locked amount: all of it
        assertEq(treasury.balance(), 0);
    }

    function test_treasury_onlyAdminCanFundAndWithdraw() public {
        bytes32 role = treasury.DEFAULT_ADMIN_ROLE();
        vm.startPrank(alice);
        acf.approve(address(treasury), 1e18);
        vm.expectRevert(abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, alice, role));
        treasury.fund(1e18);
        vm.expectRevert(abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, alice, role));
        treasury.withdraw(alice, 1e18);
        vm.stopPrank();
    }

    function test_treasury_onlyEngineCanPay() public {
        bytes32 role = treasury.ENGINE_ROLE();
        vm.prank(quoteSigner);
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, quoteSigner, role)
        );
        treasury.pay(quoteSigner, 1e18, 1, XAU, 1);
        vm.prank(admin); // not even the admin: payouts only come from closing trades
        vm.expectRevert(abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, admin, role));
        treasury.pay(admin, 1e18, 1, XAU, 1);
    }

    // ═════════════════════════════ fuzz ═════════════════════════════

    function testFuzz_openClose(uint256 amount, uint256 entryUsd, uint256 exitUsd) public {
        amount = bound(amount, 1e18, 10_000e18);
        entryUsd = bound(entryUsd, 0.01e18, 100_000e18);
        exitUsd = bound(exitUsd, entryUsd / 2, entryUsd * 5); // within what the 1M ACF test Treasury can pay

        uint256 aliceBefore = acf.balanceOf(alice);
        uint256 id = _open(alice, XAU, entryUsd, amount);
        _skipHoldTime();
        uint256 payout = _close(alice, id, exitUsd);

        assertEq(acf.balanceOf(alice), aliceBefore - amount + payout);
        assertEq(acf.balanceOf(alice) + treasury.balance(), aliceBefore + TREASURY_FUND);
        if (exitUsd == entryUsd) assertLt(payout, amount); // fees: never profitable flat
    }
}

/// @dev Minimal smart-contract wallet: forwards the buy as itself.
contract SmartWallet {
    function openOn(
        TradingEngine e,
        TradingEngine.OpenQuote calldata q,
        bytes calldata sig,
        TradingEngine.SignedPrice[] calldata px
    ) external returns (uint256) {
        return e.open(q, sig, px, type(uint256).max);
    }
}
