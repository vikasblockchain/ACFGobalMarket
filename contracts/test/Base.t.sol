// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {MockACF} from "../src/mocks/MockACF.sol";
import {MockAcfPriceSource} from "../src/mocks/MockAcfPriceSource.sol";
import {Treasury} from "../src/Treasury.sol";
import {TradingEngine} from "../src/TradingEngine.sol";
import {PriceKit} from "./PriceKit.sol";

abstract contract BaseTest is PriceKit {
    bytes32 constant XAU = bytes32("XAU");
    bytes32 constant XAG = bytes32("XAG");

    address admin = makeAddr("admin");
    address quoteSigner; // backend quote key in slot 0 (e.g. AWS KMS)
    uint256 quoteSignerPk;
    address quoteSigner2; // slot 1 (e.g. GCP KMS)
    uint256 quoteSigner2Pk;
    address liquidator = makeAddr("liquidator-bot-0"); // e.g. the AWS bot
    address liquidator2 = makeAddr("liquidator-bot-1"); // e.g. the GCP bot
    address alice;
    uint256 alicePk;
    address bob;
    uint256 bobPk;

    MockACF acf;
    Treasury treasury;
    TradingEngine engine;

    uint256 constant ACF_USD = 1e18; // $1 (MockAcfPriceSource starts at 1e8 with 8 decimals)
    MockAcfPriceSource acfPrice;
    uint256 constant XAU_USD = 4000e18;
    uint256 constant TREASURY_FUND = 1_000_000e18;

    uint256 internal nonceCounter;

    function setUp() public virtual {
        vm.warp(1_750_000_000);
        _initSigners();
        (alice, alicePk) = makeAddrAndKey("alice");
        (bob, bobPk) = makeAddrAndKey("bob");
        (quoteSigner, quoteSignerPk) = makeAddrAndKey("quote-signer");
        (quoteSigner2, quoteSigner2Pk) = makeAddrAndKey("quote-signer-2");

        acf = new MockACF();
        acfPrice = new MockAcfPriceSource();
        treasury = new Treasury(admin, acf);
        engine = _newEngine(treasury);

        vm.startPrank(admin);
        treasury.grantRole(treasury.ENGINE_ROLE(), address(engine));
        engine.setAssetTradable(_ids(XAU, XAG), true);
        engine.setPriceSigners(_signerList(), 2);
        vm.stopPrank();

        acf.mint(admin, TREASURY_FUND);
        vm.startPrank(admin); // only the admin can fund
        acf.approve(address(treasury), TREASURY_FUND);
        treasury.fund(TREASURY_FUND);
        vm.stopPrank();

        _fundUser(alice, 100_000e18);
        _fundUser(bob, 100_000e18);
    }

    function _newEngine(Treasury t) internal returns (TradingEngine) {
        return new TradingEngine(
            admin,
            acf,
            t,
            [quoteSigner, quoteSigner2],
            [liquidator, liquidator2],
            TradingEngine.AcfPriceSource(address(acfPrice), MockAcfPriceSource.priceE18.selector, 18),
            [uint256(0.01e18), 1000e18],
            defaultParams(),
            defaultLeverage()
        );
    }

    function defaultParams() internal pure returns (TradingEngine.Params memory) {
        return TradingEngine.Params({openFeeBps: 10, closeFeeBps: 10, minHoldTime: 60});
    }

    /// @dev 1x always; 5x below 1,000 ACF; 10x from 1,000 ACF; liquidation at a 95% loss.
    function defaultLeverage() internal pure returns (TradingEngine.LeverageParams memory) {
        return TradingEngine.LeverageParams({
            highLeverageFrom: 1000e18, lowLeverage: 5, highLeverage: 10, liquidationLossBps: 9500
        });
    }

    /// @dev A position's value if sold at `usdPrice`, from the engine's own public maths
    ///      (`computePayout`, `acfUsdPrice`): what the backend and dashboard compute off-chain.
    struct Pos {
        uint256 equityUsd;
        uint256 payout;
        uint256 closeFee;
        uint256 payoutUsd;
        int256 pnl;
        int256 pnlBps;
        bool liquidatable;
    }

    function _position(uint256 id, uint256 usdPrice) internal view returns (Pos memory p) {
        TradingEngine.Trade memory t = engine.getTrade(id);
        (, uint16 closeFeeBps,) = engine.params();
        uint256 valueUsd = uint256(t.units) * usdPrice / 1e18;
        uint256 borrowed = uint256(t.marginUsd) * (t.leverage - 1);
        p.equityUsd = valueUsd > borrowed ? valueUsd - borrowed : 0;
        uint256 acfUsd = engine.acfUsdPrice();
        (p.payout, p.closeFee) = engine.computePayout(t.units, usdPrice, t.marginUsd, t.leverage, acfUsd, closeFeeBps);
        p.payoutUsd = p.payout * acfUsd / 1e18;
        p.pnl = int256(p.payout) - int256(uint256(t.acfIn));
        uint256 stakeUsd = uint256(t.marginUsd) * t.acfIn / t.margin;
        p.pnlBps = (int256(p.payoutUsd) - int256(stakeUsd)) * 10_000 / int256(stakeUsd);
        p.liquidatable = t.leverage > 1 && usdPrice <= t.liquidationUsd;
    }

    function _tradeIds(uint256 id) internal pure returns (uint256[] memory l) {
        l = new uint256[](1);
        l[0] = id;
    }

    function _ids(bytes32 a) internal pure returns (bytes32[] memory l) {
        l = new bytes32[](1);
        l[0] = a;
    }

    function _ids(bytes32 a, bytes32 b) internal pure returns (bytes32[] memory l) {
        l = new bytes32[](2);
        l[0] = a;
        l[1] = b;
    }

    function _fundUser(address u, uint256 amt) internal {
        acf.mint(u, amt);
        vm.prank(u);
        acf.approve(address(engine), type(uint256).max);
    }

    function _now() internal view returns (uint256) {
        return vm.getBlockTimestamp();
    }

    /// @dev Move past the minimum hold time.
    function _skipHoldTime() internal {
        vm.warp(_now() + 1 hours + 1);
    }

    // ───────────── quote builders (the backend's job) ─────────────

    function _quoteOpen(address trader, bytes32 asset, uint256 acfIn, uint256 usd)
        internal
        returns (TradingEngine.OpenQuote memory q, bytes memory sig)
    {
        return _quoteOpenOn(engine, trader, asset, acfIn, usd);
    }

    function _quoteOpenOn(TradingEngine e, address trader, bytes32 asset, uint256 acfIn, uint256 usd)
        internal
        returns (TradingEngine.OpenQuote memory q, bytes memory sig)
    {
        return _quoteOpenLevOn(e, trader, asset, acfIn, 1, usd);
    }

    function _quoteOpenLev(address trader, bytes32 asset, uint256 acfIn, uint256 lev, uint256 usd)
        internal
        returns (TradingEngine.OpenQuote memory q, bytes memory sig)
    {
        return _quoteOpenLevOn(engine, trader, asset, acfIn, lev, usd);
    }

    function _quoteOpenLevOn(TradingEngine e, address trader, bytes32 asset, uint256 acfIn, uint256 lev, uint256 usd)
        internal
        returns (TradingEngine.OpenQuote memory q, bytes memory sig)
    {
        q = TradingEngine.OpenQuote({
            trader: trader,
            assetId: asset,
            acfIn: acfIn,
            leverage: lev,
            usdPrice: usd,
            nonce: ++nonceCounter,
            deadline: _now() + 20
        });
        sig = _sign(quoteSignerPk, e.hashOpenQuote(q));
    }

    function _quoteClose(address trader, uint256 tradeId, uint256 usd)
        internal
        returns (TradingEngine.CloseQuote memory q, bytes memory sig)
    {
        return _quoteCloseOn(engine, trader, tradeId, usd);
    }

    function _quoteCloseOn(TradingEngine e, address trader, uint256 tradeId, uint256 usd)
        internal
        returns (TradingEngine.CloseQuote memory q, bytes memory sig)
    {
        q = TradingEngine.CloseQuote({
            trader: trader, tradeId: tradeId, usdPrice: usd, nonce: ++nonceCounter, deadline: _now() + 20
        });
        sig = _sign(quoteSignerPk, e.hashCloseQuote(q));
    }

    function _px(bytes32 asset, uint256 usd) internal view returns (TradingEngine.SignedPrice[] memory) {
        return _pxOf(engine, asset, usd);
    }

    function _sign(uint256 pk, bytes32 digest) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
        return abi.encodePacked(r, s, v);
    }

    /// @dev Quote, then the trader sends the buy from their own wallet.
    function _open(address u, bytes32 asset, uint256 usd, uint256 amount) internal returns (uint256 id) {
        return _openLev(u, asset, usd, amount, 1);
    }

    function _openLev(address u, bytes32 asset, uint256 usd, uint256 amount, uint256 lev)
        internal
        returns (uint256 id)
    {
        (TradingEngine.OpenQuote memory q, bytes memory sig) = _quoteOpenLev(u, asset, amount, lev, usd);
        TradingEngine.SignedPrice[] memory px = _px(asset, usd);
        vm.prank(u);
        id = engine.open(q, sig, px, type(uint256).max);
    }

    function _close(address u, uint256 id, uint256 usd) internal returns (uint256 payout) {
        (TradingEngine.CloseQuote memory q, bytes memory sig) = _quoteClose(u, id, usd);
        TradingEngine.SignedPrice[] memory px = _px(engine.getTrade(id).assetId, usd);
        vm.prank(u);
        payout = engine.close(q, sig, px, 0);
    }
}
