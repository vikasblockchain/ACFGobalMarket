// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {BaseTest} from "./Base.t.sol";
import {TradingEngine} from "../src/TradingEngine.sol";
import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";

/// @dev Every permission-protected function: a stranger (and every other role that is NOT allowed)
///      is refused with the exact error, and the state is unchanged afterwards. Added after the
///      Amoy access-control audit, which found these guards correct but not all proven by a test.
contract AccessControlTest is BaseTest {
    address guardian = makeAddr("guardian");

    function setUp() public override {
        super.setUp();
        bytes32 g = engine.GUARDIAN_ROLE();
        vm.prank(admin);
        engine.grantRole(g, guardian);
    }

    /// everyone who holds some role, but not the admin role
    function _nonAdmins() internal view returns (address[5] memory c) {
        c = [alice, quoteSigner, liquidator, signerAddrs[0], guardian];
    }

    // roles are read BEFORE vm.prank: a call such as engine.DEFAULT_ADMIN_ROLE() would use up the prank
    function _expectUnauthorized(address who, bytes32 role) internal {
        vm.expectRevert(abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, who, role));
    }

    function test_setOracleParams_onlyAdmin() public {
        (, uint32 ageBefore, uint16 spreadBefore,) = engine.oracle();
        address[5] memory c = _nonAdmins();
        for (uint256 i; i < c.length; ++i) {
            bytes32 role_ = engine.DEFAULT_ADMIN_ROLE();
            vm.prank(c[i]);
            _expectUnauthorized(c[i], role_);
            engine.setOracleParams(30, 10);
        }
        (, uint32 age, uint16 spread,) = engine.oracle();
        assertEq(age, ageBefore);
        assertEq(spread, spreadBefore);
    }

    function test_setLiquidationReportAge_onlyAdmin() public {
        address[5] memory c = _nonAdmins();
        for (uint256 i; i < c.length; ++i) {
            bytes32 role_ = engine.DEFAULT_ADMIN_ROLE();
            vm.prank(c[i]);
            _expectUnauthorized(c[i], role_);
            engine.setLiquidationReportAge(60);
        }
    }

    function test_pause_onlyGuardian() public {
        address[4] memory c = [alice, quoteSigner, liquidator, signerAddrs[0]];
        for (uint256 i; i < c.length; ++i) {
            bytes32 role_ = engine.GUARDIAN_ROLE();
            vm.prank(c[i]);
            _expectUnauthorized(c[i], role_);
            engine.pause();
        }
        assertFalse(engine.paused());
        vm.prank(guardian);
        engine.pause();
        assertTrue(engine.paused());
    }

    function test_unpause_onlyAdmin_evenGuardianRefused() public {
        vm.prank(guardian);
        engine.pause();
        address[5] memory c = _nonAdmins();
        for (uint256 i; i < c.length; ++i) {
            bytes32 role_ = engine.DEFAULT_ADMIN_ROLE();
            vm.prank(c[i]);
            _expectUnauthorized(c[i], role_);
            engine.unpause();
        }
        assertTrue(engine.paused());
    }

    function test_setPriceSigners_onlyAdmin_evenPriceSignersRefused() public {
        address[] memory s = new address[](3);
        for (uint256 i; i < 3; ++i) s[i] = makeAddr(string.concat("evil-signer-", vm.toString(i)));
        address[5] memory c = _nonAdmins();
        for (uint256 i; i < c.length; ++i) {
            bytes32 role_ = engine.DEFAULT_ADMIN_ROLE();
            vm.prank(c[i]);
            _expectUnauthorized(c[i], role_);
            engine.setPriceSigners(s, 2);
        }
        assertTrue(engine.isPriceSigner(signerAddrs[0]));
        assertFalse(engine.isPriceSigner(s[0]));
    }

    function test_engineRoles_onlyAdminCanGrantOrRevoke() public {
        bytes32[2] memory roles = [engine.DEFAULT_ADMIN_ROLE(), engine.GUARDIAN_ROLE()];
        address[5] memory c = _nonAdmins();
        for (uint256 r; r < roles.length; ++r) {
            for (uint256 i; i < c.length; ++i) {
                bytes32 role_ = engine.DEFAULT_ADMIN_ROLE();
                vm.prank(c[i]);
                _expectUnauthorized(c[i], role_);
                engine.grantRole(roles[r], c[i]); // e.g. take over as admin
                role_ = engine.DEFAULT_ADMIN_ROLE();
                vm.prank(c[i]);
                _expectUnauthorized(c[i], role_);
                engine.revokeRole(roles[r], r == 0 ? admin : guardian);
            }
        }
        assertTrue(engine.hasRole(engine.DEFAULT_ADMIN_ROLE(), admin));
        assertEq(engine.getRoleMemberCount(engine.DEFAULT_ADMIN_ROLE()), 1);
        assertTrue(engine.hasRole(engine.GUARDIAN_ROLE(), guardian));
    }

    function test_renounceRole_onlyForYourself() public {
        bytes32 a = engine.DEFAULT_ADMIN_ROLE();
        vm.prank(alice);
        vm.expectRevert(IAccessControl.AccessControlBadConfirmation.selector);
        engine.renounceRole(a, admin);
        assertTrue(engine.hasRole(a, admin));
    }

    function test_cancelNonce_onlyCancelsYourOwn() public {
        (TradingEngine.OpenQuote memory q, bytes memory sig) = _quoteOpen(alice, XAU, 1000e18, 4000e18);
        vm.prank(bob);
        engine.cancelNonce(q.nonce); // bob burns HIS nonce with that number
        assertTrue(engine.nonceUsed(bob, q.nonce));
        assertFalse(engine.nonceUsed(alice, q.nonce));
        TradingEngine.SignedPrice[] memory px = _px(XAU, 4000e18);
        vm.prank(alice);
        engine.open(q, sig, px, type(uint256).max); // alice's quote still works
    }

    function test_treasuryRoles_onlyAdminCanGrantOrRevoke() public {
        bytes32 adminRole = treasury.DEFAULT_ADMIN_ROLE();
        bytes32[2] memory roles = [treasury.ENGINE_ROLE(), adminRole];
        address[5] memory c = [alice, quoteSigner, liquidator, signerAddrs[0], address(engine)];
        for (uint256 r; r < roles.length; ++r) {
            for (uint256 i; i < c.length; ++i) {
                vm.prank(c[i]);
                _expectUnauthorized(c[i], adminRole);
                treasury.grantRole(roles[r], c[i]); // ENGINE_ROLE would let them call pay()
                vm.prank(c[i]);
                _expectUnauthorized(c[i], adminRole);
                treasury.revokeRole(roles[r], r == 0 ? address(engine) : admin);
            }
        }
        assertEq(treasury.getRoleMemberCount(treasury.ENGINE_ROLE()), 1);
        assertTrue(treasury.hasRole(treasury.ENGINE_ROLE(), address(engine)));
    }

    function test_treasury_fundAndWithdraw_onlyAdmin() public {
        address[5] memory c = [alice, quoteSigner, liquidator, signerAddrs[0], address(engine)];
        for (uint256 i; i < c.length; ++i) {
            bytes32 role_ = treasury.DEFAULT_ADMIN_ROLE();
            vm.prank(c[i]);
            _expectUnauthorized(c[i], role_);
            treasury.withdraw(c[i], 1e18);
            role_ = treasury.DEFAULT_ADMIN_ROLE();
            vm.prank(c[i]);
            _expectUnauthorized(c[i], role_);
            treasury.fund(1e18);
        }
    }

    function test_treasury_payAndRecordStake_onlyEngine_evenAdminRefused() public {
        bytes32 role = treasury.ENGINE_ROLE();
        address[4] memory c = [alice, admin, quoteSigner, liquidator];
        for (uint256 i; i < c.length; ++i) {
            vm.prank(c[i]);
            _expectUnauthorized(c[i], role);
            treasury.pay(c[i], 1e18, 1, XAU, 1);
            vm.prank(c[i]);
            _expectUnauthorized(c[i], role);
            treasury.recordStake(1, c[i], XAU, 1e18);
        }
    }
}
