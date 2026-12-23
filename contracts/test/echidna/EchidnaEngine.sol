// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {MockACF} from "../../src/mocks/MockACF.sol";
import {MockAcfPriceSource} from "../../src/mocks/MockAcfPriceSource.sol";
import {Treasury} from "../../src/Treasury.sol";
import {TradingEngine} from "../../src/TradingEngine.sol";

/// @dev hevm cheat codes supported by Echidna.
interface IHevm {
    function warp(uint256) external;
    function sign(uint256 sk, bytes32 digest) external returns (uint8 v, bytes32 r, bytes32 s);
    function addr(uint256 sk) external returns (address);
    function prank(address) external;
}

/// @notice Echidna property harness (assertion mode). The harness itself is the trader and
///         also plays attacker. It deploys the whole system and Echidna calls the public
///         functions below in random order with random inputs; every `assert` must always hold.
///
///   docker run --rm -v "$PWD":/src -w /src ghcr.io/trailofbits/eth-security-toolbox:nightly \
///     echidna test/echidna/EchidnaEngine.sol --contract EchidnaEngine --config test/echidna/echidna.yaml
contract EchidnaEngine {
    IHevm constant hevm = IHevm(0x7109709ECfa91a80626fF3989D68f67F5b1DD12D);
    bytes32 constant XAU = bytes32("XAU");

    MockACF acf;
    MockAcfPriceSource acfPrice;
    Treasury treasury;
    TradingEngine engine;

    uint256 constant QUOTE_PK = 0xA11CE;
    uint256 constant QUOTE2_PK = 0xB0B;
    uint256 constant LIQ_PK = 0x11D;
    uint256[3] signerPks; // sorted by address
    address[3] signerAddrs;
    address quoteSigner;
    address liquidator;

    uint256 constant START_BALANCE = 10_000_000e18;
    uint256 constant TREASURY_FUND = 100_000_000e18;
    uint256 public price = 4000e18; // gold, moved by the fuzzer
    uint256 nonce;
    uint256[] openIds;
    uint256 lastUsedNonce;
    bool haveUsedNonce;

    constructor() {
        hevm.warp(1_750_000_000);
        acf = new MockACF();
        acfPrice = new MockAcfPriceSource();
        treasury = new Treasury(address(this), acf);

        uint256[3] memory pks = [uint256(0x5161), 0x5162, 0x5163];
        address[3] memory as_;
        for (uint256 i; i < 3; ++i) {
            as_[i] = hevm.addr(pks[i]);
        }
        for (uint256 i; i < 3; ++i) {
            for (uint256 j = i + 1; j < 3; ++j) {
                if (as_[j] < as_[i]) {
                    (as_[i], as_[j]) = (as_[j], as_[i]);
                    (pks[i], pks[j]) = (pks[j], pks[i]);
                }
            }
        }
        signerPks = pks;
        signerAddrs = as_;
        quoteSigner = hevm.addr(QUOTE_PK);
        liquidator = hevm.addr(LIQ_PK);

        engine = new TradingEngine(
            address(this),
            acf,
            treasury,
            [quoteSigner, hevm.addr(QUOTE2_PK)],
            [liquidator, address(0xDEAD)],
            TradingEngine.AcfPriceSource(address(acfPrice), MockAcfPriceSource.priceE18.selector, 18),
            [uint256(0.01e18), 1000e18],
            TradingEngine.Params({openFeeBps: 10, closeFeeBps: 10, minHoldTime: 60}),
            TradingEngine.LeverageParams({
                highLeverageFrom: 1000e18, lowLeverage: 5, highLeverage: 10, liquidationLossBps: 9500
            })
        );
        treasury.grantRole(treasury.ENGINE_ROLE(), address(engine));
        bytes32[] memory ids = new bytes32[](1);
        ids[0] = XAU;
        engine.setAssetTradable(ids, true);
        address[] memory list = new address[](3);
        for (uint256 i; i < 3; ++i) {
            list[i] = signerAddrs[i];
        }
        engine.setPriceSigners(list, 2);

        acf.mint(address(this), START_BALANCE + TREASURY_FUND);
        acf.approve(address(treasury), TREASURY_FUND);
        treasury.fund(TREASURY_FUND);
        // the harness renounces admin so later admin calls from it must fail
        acf.approve(address(engine), type(uint256).max);
        engine.grantRole(engine.GUARDIAN_ROLE(), address(0xBEEF));
        engine.renounceRole(engine.GUARDIAN_ROLE(), address(this));
        engine.grantRole(engine.DEFAULT_ADMIN_ROLE(), address(0xADD1));
        engine.renounceRole(engine.DEFAULT_ADMIN_ROLE(), address(this));
        treasury.grantRole(treasury.DEFAULT_ADMIN_ROLE(), address(0xADD1));
        treasury.renounceRole(treasury.DEFAULT_ADMIN_ROLE(), address(this));
    }

    // ───────────── helpers ─────────────

    function _sig(uint256 pk, bytes32 digest) internal returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = hevm.sign(pk, digest);
        return abi.encodePacked(r, s, v);
    }

    function _px(uint256 usd, uint256 at) internal returns (TradingEngine.SignedPrice[] memory px) {
        px = new TradingEngine.SignedPrice[](2);
        for (uint256 i; i < 2; ++i) {
            px[i] = TradingEngine.SignedPrice(usd, at, _sig(signerPks[i], engine.hashPriceReport(XAU, usd, at)));
        }
    }

    function _openQuote(uint256 acfIn, uint256 lev, uint256 usd, uint256 pk)
        internal
        returns (TradingEngine.OpenQuote memory q, bytes memory sig)
    {
        q = TradingEngine.OpenQuote(address(this), XAU, acfIn, lev, usd, ++nonce, block.timestamp + 20);
        sig = _sig(pk, engine.hashOpenQuote(q));
    }

    function _total() internal view returns (uint256) {
        return acf.balanceOf(address(this)) + treasury.balance() + acf.balanceOf(address(engine));
    }

    // ───────────── actions (Echidna calls these randomly) ─────────────

    function movePrice(uint256 bps) public {
        bps = 5000 + (bps % 10_001); // -50% .. +50% in one step: no jump guard
        uint256 next = price * bps / 10_000;
        if (next >= 1e15) price = next;
    }

    function moveAcfPrice(uint256 bps) public {
        bps = 8000 + (bps % 4_001); // -20% .. +20%
        uint256 next = acfPrice.price() * bps / 10_000;
        if (next >= 0.02e8 && next <= 900e8) acfPrice.setPrice(next);
    }

    function warp(uint256 s) public {
        hevm.warp(block.timestamp + (s % 3 hours) + 1);
    }

    function open(uint256 amount, uint256 levSeed) public {
        amount = 1 + (amount % 20_000e18);
        uint256 lev = levSeed % 3 == 0 ? 1 : (amount < 1000e18 ? 5 : 10);
        (TradingEngine.OpenQuote memory q, bytes memory sig) = _openQuote(amount, lev, price, QUOTE_PK);
        TradingEngine.SignedPrice[] memory px = _px(price, block.timestamp);
        uint256 before = _total();
        try engine.open(q, sig, px, type(uint256).max) returns (uint256 id) {
            openIds.push(id);
            lastUsedNonce = q.nonce;
            haveUsedNonce = true;
            TradingEngine.Trade memory t = engine.getTrade(id);
            assert(t.owner == address(this));
            assert(t.leverage == lev);
            assert(t.margin <= t.acfIn);
            if (lev > 1) assert(t.liquidationUsd > 0 && t.liquidationUsd < t.entryUsd);
            else assert(t.liquidationUsd == 0);
        } catch {}
        assert(_total() == before); // a buy only moves ACF between trader and Treasury
    }

    function close(uint256 idx) public {
        if (openIds.length == 0) return;
        idx = idx % openIds.length;
        uint256 id = openIds[idx];
        TradingEngine.Trade memory t = engine.getTrade(id);
        TradingEngine.CloseQuote memory q =
            TradingEngine.CloseQuote(address(this), id, price, ++nonce, block.timestamp + 20);
        bytes memory sig = _sig(QUOTE_PK, engine.hashCloseQuote(q));
        TradingEngine.SignedPrice[] memory px = _px(price, block.timestamp);
        uint256 balBefore = acf.balanceOf(address(this));
        try engine.close(q, sig, px, 0) returns (uint256 payout) {
            assert(acf.balanceOf(address(this)) == balBefore + payout);
            // equity can never be negative, and with 1x a payout never exceeds the position value
            uint256 priceAcf = engine.toAcfPrice(price);
            uint256 value = uint256(t.units) * priceAcf / 1e18;
            assert(payout <= value);
            if (t.leverage == 1) assert(payout <= value);
            openIds[idx] = openIds[openIds.length - 1];
            openIds.pop();
        } catch {}
    }

    function liquidateAll() public {
        if (openIds.length == 0) return;
        TradingEngine.SignedPrice[] memory px = _px(price, block.timestamp);
        uint256 treasuryBefore = treasury.balance();
        hevm.prank(liquidator);
        try engine.liquidate(XAU, openIds, px) returns (uint256) {
            assert(treasury.balance() == treasuryBefore); // liquidation never pays anyone
            for (uint256 k = openIds.length; k > 0; --k) {
                TradingEngine.Trade memory t = engine.getTrade(openIds[k - 1]);
                if (t.status == TradingEngine.Status.Liquidated) {
                    assert(t.leverage > 1);
                    assert(price <= t.liquidationUsd); // never liquidated above its USD level
                    assert(t.payout == 0);
                    openIds[k - 1] = openIds[openIds.length - 1];
                    openIds.pop();
                } else if (t.status == TradingEngine.Status.Open && t.leverage > 1) {
                    assert(price > t.liquidationUsd); // nothing liquidatable was left open
                }
            }
        } catch {}
    }

    // ───────────── attacks: each must always fail ─────────────

    /// A quote signed by a random key (not one of the two quote keys) must never trade.
    function attack_forgedQuote(uint256 pk, uint256 amount) public {
        pk = 1 + (pk % (type(uint128).max));
        if (pk == QUOTE_PK || pk == QUOTE2_PK) return;
        (TradingEngine.OpenQuote memory q, bytes memory sig) = _openQuote(1 + (amount % 1000e18), 1, price, pk);
        TradingEngine.SignedPrice[] memory px = _px(price, block.timestamp);
        try engine.open(q, sig, px, type(uint256).max) {
            assert(false);
        } catch {}
    }

    /// A quote whose price differs from the signed reports must never trade.
    function attack_quotePriceMismatch(uint256 delta) public {
        delta = 1 + (delta % price);
        (TradingEngine.OpenQuote memory q, bytes memory sig) = _openQuote(100e18, 1, price - delta + 1, QUOTE_PK);
        if (q.usdPrice == price) return;
        TradingEngine.SignedPrice[] memory px = _px(price, block.timestamp);
        try engine.open(q, sig, px, type(uint256).max) {
            assert(false);
        } catch {}
    }

    /// Price reports signed by an unregistered key must never be accepted.
    function attack_fakePriceSigner(uint256 pk) public {
        pk = 1 + (pk % (type(uint128).max));
        address a = hevm.addr(pk);
        if (engine.isPriceSigner(a)) return;
        TradingEngine.SignedPrice[] memory px = new TradingEngine.SignedPrice[](2);
        TradingEngine.SignedPrice memory fake = TradingEngine.SignedPrice(
            1e18, block.timestamp, _sig(pk, engine.hashPriceReport(XAU, 1e18, block.timestamp))
        );
        TradingEngine.SignedPrice memory real = TradingEngine.SignedPrice(
            1e18, block.timestamp, _sig(signerPks[0], engine.hashPriceReport(XAU, 1e18, block.timestamp))
        );
        (px[0], px[1]) = a < signerAddrs[0] ? (fake, real) : (real, fake);
        try engine.verifyPrices(XAU, px) {
            assert(false);
        } catch {}
    }

    /// A single genuine signer must never be enough (threshold 2).
    function attack_singleSigner(uint256 usd) public {
        usd = 1 + (usd % 1e30);
        TradingEngine.SignedPrice[] memory px = new TradingEngine.SignedPrice[](1);
        px[0] = TradingEngine.SignedPrice(
            usd, block.timestamp, _sig(signerPks[0], engine.hashPriceReport(XAU, usd, block.timestamp))
        );
        try engine.verifyPrices(XAU, px) {
            assert(false);
        } catch {}
    }

    /// The same signer twice must never count as two.
    function attack_duplicateSigner() public {
        TradingEngine.SignedPrice[] memory px = new TradingEngine.SignedPrice[](2);
        bytes memory s0 = _sig(signerPks[0], engine.hashPriceReport(XAU, price, block.timestamp));
        px[0] = TradingEngine.SignedPrice(price, block.timestamp, s0);
        px[1] = TradingEngine.SignedPrice(price, block.timestamp, s0);
        try engine.verifyPrices(XAU, px) {
            assert(false);
        } catch {}
    }

    /// A used quote must never work twice.
    function attack_replayLastQuote(uint256 amount) public {
        if (!haveUsedNonce) return;
        TradingEngine.OpenQuote memory q = TradingEngine.OpenQuote(
            address(this), XAU, 1 + (amount % 1000e18), 1, price, lastUsedNonce, block.timestamp + 20
        );
        bytes memory sig = _sig(QUOTE_PK, engine.hashOpenQuote(q));
        TradingEngine.SignedPrice[] memory px = _px(price, block.timestamp);
        try engine.open(q, sig, px, type(uint256).max) {
            assert(false);
        } catch {}
    }

    /// Without the admin role, nothing can be configured or taken.
    function attack_adminFunctions(uint256 which, address who) public {
        bytes32[] memory ids = new bytes32[](1);
        ids[0] = keccak256(abi.encode(who));
        address[] memory accts = new address[](1);
        accts[0] = who == address(0) ? address(1) : who;
        uint256 w = which % 9;
        bool ok = true;
        if (w == 0) {
            try treasury.withdraw(address(this), 1) {}
            catch {
                ok = false;
            }
        } else if (w == 1) {
            try engine.setTreasury(Treasury(who)) {}
            catch {
                ok = false;
            }
        } else if (w == 2) {
            try engine.setAssetTradable(ids, true) {}
            catch {
                ok = false;
            }
        } else if (w == 3) {
            try engine.setBlacklisted(accts, true) {}
            catch {
                ok = false;
            }
        } else if (w == 4) {
            try engine.setQuoteSigner(0, accts[0]) {}
            catch {
                ok = false;
            }
        } else if (w == 5) {
            try engine.setLiquidator(0, accts[0]) {}
            catch {
                ok = false;
            }
        } else if (w == 6) {
            try engine.adminRefund(new uint256[](0)) {}
            catch {
                ok = false;
            }
        } else if (w == 7) {
            try engine.pause() {}
            catch {
                ok = false;
            }
        } else {
            try treasury.pay(address(this), 1, 1, XAU, 1) {}
            catch {
                ok = false;
            }
        }
        assert(!ok);
    }

    /// Only the registered bots may liquidate: the harness itself must always be refused.
    function attack_liquidateWithoutRole() public {
        if (openIds.length == 0) return;
        TradingEngine.SignedPrice[] memory px = _px(price, block.timestamp);
        try engine.liquidate(XAU, openIds, px) {
            assert(false);
        } catch {}
    }

    /// Old prices must never be usable for liquidation (15 s limit).
    function attack_staleLiquidation(uint256 age) public {
        if (openIds.length == 0) return;
        age = 16 + (age % 600);
        if (block.timestamp < age) return;
        TradingEngine.SignedPrice[] memory px = _px(price, block.timestamp - age);
        hevm.prank(liquidator);
        try engine.liquidate(XAU, openIds, px) {
            assert(false);
        } catch {}
    }

    // ───────────── invariants checked after every action ─────────────

    function check_invariants() public view {
        // ACF is never created or destroyed by the system
        assert(_total() == START_BALANCE + TREASURY_FUND);
        // the engine never holds ACF
        assert(acf.balanceOf(address(engine)) == 0);
        // open interest equals the stakes of open trades; counters agree
        uint256 sum;
        for (uint256 i; i < openIds.length; ++i) {
            TradingEngine.Trade memory t = engine.getTrade(openIds[i]);
            assert(t.status == TradingEngine.Status.Open);
            sum += t.acfIn;
        }
        assert(engine.openInterest(XAU) == sum);
        (uint64 openTrades,,,,,,, uint128 paidOut,) = engine.stats();
        assert(openTrades == openIds.length);
        assert(paidOut == treasury.totalPaid());
        // Treasury accounting matches its balance
        assert(
            treasury.balance()
                == treasury.totalFunded() + treasury.totalStakesReceived() - treasury.totalPaid()
                    - treasury.totalWithdrawn()
        );
    }
}
