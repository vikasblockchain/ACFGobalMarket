// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {MockAcfPriceSource} from "../src/mocks/MockAcfPriceSource.sol";
import {MockACF} from "../src/mocks/MockACF.sol";
import {TradingEngine} from "../src/TradingEngine.sol";
import {Deploy} from "../script/Deploy.s.sol";

/// @dev The test ACF/USD price is deployed on public testnets (Amoy). Only its owner may change it:
///      otherwise anyone could move ACF/USD between a buy and a sell and drain the Treasury.
contract MockAcfPriceSourceTest is Test {
    MockAcfPriceSource src;
    address owner = address(this);
    address stranger = makeAddr("stranger");
    address newOwner = makeAddr("newOwner");

    function setUp() public {
        src = new MockAcfPriceSource();
    }

    function test_deployerIsOwner_priceStartsAtOneDollar() public view {
        assertEq(src.owner(), owner);
        assertEq(src.priceE18(), 1e18);
    }

    function test_ownerCanSetPrice() public {
        src.setPrice(0.75e8);
        assertEq(src.priceE18(), 0.75e18);
        assertEq(src.getPrice(), 0.75e8);
    }

    function test_strangerCannotSetPrice() public {
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(MockAcfPriceSource.NotOwner.selector, stranger));
        src.setPrice(1000e8);
        assertEq(src.priceE18(), 1e18); // unchanged
    }

    function testFuzz_nobodyButOwnerCanSetPrice(address caller, uint256 p) public {
        vm.assume(caller != owner);
        vm.prank(caller);
        vm.expectRevert(abi.encodeWithSelector(MockAcfPriceSource.NotOwner.selector, caller));
        src.setPrice(p);
    }

    function test_strangerCannotTakeOwnership() public {
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(MockAcfPriceSource.NotOwner.selector, stranger));
        src.transferOwnership(stranger);
        assertEq(src.owner(), owner);
    }

    function test_transferOwnership_oldOwnerLosesControl() public {
        src.transferOwnership(newOwner);
        assertEq(src.owner(), newOwner);
        vm.expectRevert(abi.encodeWithSelector(MockAcfPriceSource.NotOwner.selector, owner));
        src.setPrice(2e8);
        vm.prank(newOwner);
        src.setPrice(2e8);
        assertEq(src.priceE18(), 2e18);
    }

    function test_cannotHandOwnershipToZero() public {
        vm.expectRevert(MockAcfPriceSource.ZeroOwner.selector);
        src.transferOwnership(address(0));
        assertEq(src.owner(), owner);
    }

    function test_refusedOnPolygonMainnet() public {
        vm.chainId(137);
        vm.expectRevert("mock not allowed on Polygon mainnet");
        src.setPrice(2e8);
    }
}

/// @dev The deploy script on a testnet: when the admin is a different wallet from the deployer, the
///      test price source ends up owned by the admin, and the deployer keeps no power anywhere.
contract DeployOwnershipTest is Test {
    /// @dev One test on purpose: vm.setEnv is process-wide, and separate deploy tests running in
    ///      parallel would read each other's settings.
    function test_deploy_ownership_andUnlockedPriceSourceRefused() public {
        _adminOwnsEverything_deployerKeepsNothing();
        _refusesUnlockedTestnetPriceSource();
    }

    function _refusesUnlockedTestnetPriceSource() internal {
        uint256 chainBefore = block.chainid;
        vm.chainId(80002);
        address open = address(new OpenPrice());
        vm.setEnv("ACF_PRICE_SOURCE", vm.toString(open));
        Deploy d = new Deploy();
        vm.expectRevert("ACF_PRICE_SOURCE on a testnet must be owner-only, owned by ADMIN or the deployer");
        d.runAndReturn();
        vm.setEnv("ACF_PRICE_SOURCE", "0x0000000000000000000000000000000000000000");
        vm.chainId(chainBefore);
    }

    function _adminOwnsEverything_deployerKeepsNothing() internal {
        uint256 deployerKey = 0xA11CE;
        address deployer = vm.addr(deployerKey);
        address admin = makeAddr("admin");
        vm.deal(deployer, 100 ether);
        vm.setEnv("DEPLOYER_PRIVATE_KEY", vm.toString(bytes32(deployerKey)));
        vm.setEnv("ADMIN", vm.toString(admin));
        vm.setEnv("QUOTE_SIGNERS", string.concat(vm.toString(makeAddr("q1")), ",", vm.toString(makeAddr("q2"))));
        vm.setEnv("LIQUIDATORS", string.concat(vm.toString(makeAddr("l1")), ",", vm.toString(makeAddr("l2"))));
        vm.setEnv(
            "PRICE_SIGNERS",
            string.concat(vm.toString(makeAddr("s1")), ",", vm.toString(makeAddr("s2")), ",", vm.toString(makeAddr("s3")))
        );
        vm.setEnv("PRICE_THRESHOLD", "2");
        vm.setEnv("ACF_PRICE_SOURCE", "0x0000000000000000000000000000000000000000");

        vm.recordLogs();
        Deploy d = new Deploy();
        (TradingEngine engine, address treasury) = d.runAndReturn();

        (address source,,) = engine.acfPriceSource();
        assertEq(MockAcfPriceSource(source).owner(), admin, "price source owned by admin");
        bytes32 adminRole = engine.DEFAULT_ADMIN_ROLE();
        assertTrue(engine.hasRole(adminRole, admin), "engine admin");
        assertFalse(engine.hasRole(adminRole, deployer), "deployer not engine admin");
        assertFalse(engine.hasRole(engine.GUARDIAN_ROLE(), deployer), "deployer not guardian");
        (bool ok, bytes memory out) =
            treasury.staticcall(abi.encodeWithSignature("hasRole(bytes32,address)", adminRole, deployer));
        assertTrue(ok && !abi.decode(out, (bool)), "deployer not treasury admin");
        (ok, out) = treasury.staticcall(abi.encodeWithSignature("hasRole(bytes32,address)", adminRole, admin));
        assertTrue(ok && abi.decode(out, (bool)), "treasury admin");

        // and the deployer can no longer move the price
        vm.prank(deployer);
        vm.expectRevert(abi.encodeWithSelector(MockAcfPriceSource.NotOwner.selector, deployer));
        MockAcfPriceSource(source).setPrice(1000e8);
    }
}

contract MockACFTest is Test {
    function test_localChain_anyoneCanMint_faucet() public {
        vm.chainId(31337);
        MockACF t = new MockACF();
        vm.prank(makeAddr("anyone"));
        t.mint(makeAddr("anyone"), 1e18);
        assertEq(t.balanceOf(makeAddr("anyone")), 1e18);
    }

    function test_publicTestnet_onlyOwnerCanMint() public {
        vm.chainId(80002);
        MockACF t = new MockACF();
        address stranger = makeAddr("stranger");
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(MockACF.NotOwner.selector, stranger));
        t.mint(stranger, 1e24);
        t.mint(address(this), 1e18); // the owner (deployer) can
        assertEq(t.totalSupply(), 1e18);
    }

    function test_neverOnMainnet() public {
        vm.chainId(137);
        MockACF t = new MockACF();
        vm.expectRevert("MockACF not allowed on Polygon mainnet");
        t.mint(address(this), 1);
    }
}

/// a price contract anyone can change (what was first deployed on Amoy)
contract OpenPrice {
    function priceE18() external pure returns (uint256) {
        return 1e18;
    }
}

