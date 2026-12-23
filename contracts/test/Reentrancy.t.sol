// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {BaseTest} from "./Base.t.sol";
import {TradingEngine} from "../src/TradingEngine.sol";

/// @dev A hostile ACF token: on its next transfer it tries to call back into the engine.
///      Same storage layout as the test token (OpenZeppelin ERC20 first), so it can replace its code.
contract ReentrantACF is ERC20 {
    address public target;
    bytes public payload;
    bytes4 public caught; // the error the engine answered the call-back with
    bool public tried;

    constructor() ERC20("x", "x") {}

    function arm(address t, bytes calldata p) external {
        target = t;
        payload = p;
        tried = false;
        caught = bytes4(0);
    }

    function _update(address from, address to, uint256 value) internal override {
        super._update(from, to, value);
        if (target != address(0) && !tried) {
            tried = true;
            (bool ok, bytes memory err) = target.call(payload);
            if (!ok && err.length >= 4) caught = bytes4(err);
        }
    }
}

/// @dev The transient reentrancy guard blocks a call back into the engine in the middle of a buy
///      or a sell, and resets afterwards so the next transaction works normally.
contract ReentrancyTest is BaseTest {
    ReentrantACF evil;

    function setUp() public override {
        super.setUp();
        // swap the test token's code for the hostile one; balances and allowances stay
        vm.etch(address(acf), address(new ReentrantACF()).code);
        evil = ReentrantACF(address(acf));
    }

    function _armLiquidateCallback() internal {
        evil.arm(
            address(engine),
            abi.encodeCall(TradingEngine.liquidate, (XAU, new uint256[](0), new TradingEngine.SignedPrice[](0)))
        );
    }

    function test_callbackDuringBuy_isBlocked() public {
        _armLiquidateCallback();
        _open(alice, XAU, XAU_USD, 1000e18); // the stake transfer calls back into the engine
        assertTrue(evil.tried());
        assertEq(evil.caught(), ReentrancyGuardTransient.ReentrancyGuardReentrantCall.selector);
    }

    function test_callbackDuringSellPayout_isBlocked() public {
        uint256 id = _open(alice, XAU, XAU_USD, 1000e18);
        _skipHoldTime();
        _armLiquidateCallback();
        _close(alice, id, XAU_USD); // the Treasury's payout transfer calls back into the engine
        assertTrue(evil.tried());
        assertEq(evil.caught(), ReentrancyGuardTransient.ReentrancyGuardReentrantCall.selector);
    }

    function test_guardResetsBetweenTransactions() public {
        _armLiquidateCallback();
        _open(alice, XAU, XAU_USD, 1000e18);
        evil.arm(address(0), ""); // disarm
        uint256 id2 = _open(alice, XAU, XAU_USD, 1000e18); // a normal next trade still works
        assertEq(uint8(engine.getTrade(id2).status), uint8(TradingEngine.Status.Open));
    }
}
