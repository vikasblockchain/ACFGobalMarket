// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Script, console2} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {MockACF} from "../src/mocks/MockACF.sol";
import {MockAcfPriceSource} from "../src/mocks/MockAcfPriceSource.sol";
import {Treasury} from "../src/Treasury.sol";
import {TradingEngine} from "../src/TradingEngine.sol";

/// @notice Deploys Treasury + TradingEngine and wires roles.
///
/// Required env:
///   ADMIN          admin wallet that will own everything (a hardware wallet; a Safe multisig can be added later)
///   QUOTE_SIGNERS  exactly two backend quote-key addresses, comma-separated (e.g. AWS KMS, GCP KMS)
///   LIQUIDATORS    exactly two liquidation-bot addresses, comma-separated (e.g. AWS bot, GCP bot)
///   PRICE_SIGNERS  addresses of the independent price signers, comma-separated
///
/// Optional env (defaults in brackets). Every one of these can also be changed after deployment
/// by the admin, within the contract's hard safety limits.
///   ACF_ADDRESS         ACF token [Polygon: 0x6a3D…4A96; local/testnet: deploys MockACF]
///   ACF_PRICE_SOURCE    ACF/USD price contract [Polygon: 0x5bE7…bD03; local/testnet: deploys a mock]
///   ACF_PRICE_FUNCTION  its no-argument price function ["priceE18()"]
///   ACF_PRICE_DECIMALS  decimals of the value it returns [18]
///   ACF_USD_MIN / ACF_USD_MAX  sanity bounds, 18 decimals [$0.01 .. $1000]
///   PRICE_THRESHOLD     price signers that must agree [simple majority]
///   OPEN_FEE_BPS / CLOSE_FEE_BPS  [10 / 10 = 0.1%]      MIN_HOLD_SEC [60]
///   HIGH_LEVERAGE_FROM  stake (18 dec) from which the high leverage applies [1000 ACF]
///   LOW_LEVERAGE / HIGH_LEVERAGE  [5 / 10]               LIQUIDATION_LOSS_BPS [9500 = 95%]
///   REPORT_MAX_AGE_SEC [60]   REPORT_MAX_SPREAD_BPS [25 = 0.25%]
///   LIQUIDATION_REPORT_MAX_AGE_SEC [15]  (prices used for liquidations; 5–60)
///
/// forge script script/Deploy.s.sol --rpc-url amoy --broadcast --verify --account <keystore>
///
/// The deployer is temporary admin while wiring, then hands everything to ADMIN and renounces.
contract Deploy is Script {
    /// Alance Token (ACF) on Polygon PoS. Verified: standard OpenZeppelin ERC-20, 18 decimals,
    /// fixed supply, no fee / pause / blocklist, not upgradeable.
    address constant POLYGON_ACF = 0x6a3DD072badABB085730346D2a5B7142bb5c4A96;
    /// ACF/AUSD swap pool on Polygon PoS; priceE18() = spot USD value of 1 ACF, 18 decimals.
    address constant POLYGON_ACF_PRICE = 0x5bE7C47e255924776c8FEb69D8C7B08c6759bD03;

    struct Config {
        address admin;
        address[] quoteSigners;
        address[] liquidators;
        address[] priceSigners;
        uint256 threshold;
        address acf;
        address priceSource;
        bytes4 priceSelector;
        uint8 priceDecimals;
        uint256 acfMin;
        uint256 acfMax;
    }

    function run() external {
        runAndReturn();
    }

    /// @dev Same as run(); returns what it deployed (used by the deploy tests).
    function runAndReturn() public returns (TradingEngine engine, address treasuryAddress) {
        Config memory c = _config();

        // DEPLOYER_PRIVATE_KEY (env) when set, e.g. by scripts/amoy-deploy.sh: the key is read inside
        // forge from the environment and never appears on a command line. Otherwise --private-key /
        // --account as usual.
        uint256 deployerKey = vm.envOr("DEPLOYER_PRIVATE_KEY", uint256(0));
        address deployer;
        if (deployerKey != 0) {
            deployer = vm.addr(deployerKey);
            vm.startBroadcast(deployerKey);
        } else {
            vm.startBroadcast();
            deployer = msg.sender;
        }

        if (c.acf == address(0)) {
            require(block.chainid != 137, "MockACF not allowed on Polygon mainnet");
            c.acf = address(new MockACF());
            console2.log("MockACF      ", c.acf);
        }
        // a supplied test price source must be locked to us: an open one let anyone drain the Treasury
        if (c.priceSource != address(0) && block.chainid != 137) {
            require(
                _ownedBy(c.priceSource, c.admin) || _ownedBy(c.priceSource, deployer),
                "ACF_PRICE_SOURCE on a testnet must be owner-only, owned by ADMIN or the deployer"
            );
        }
        if (c.priceSource == address(0)) {
            require(block.chainid != 137, "mock ACF price not allowed on Polygon mainnet");
            c.priceSource = address(new MockAcfPriceSource());
            c.priceSelector = MockAcfPriceSource.priceE18.selector;
            c.priceDecimals = 18;
            console2.log("MockAcfPrice ", c.priceSource);
        }

        Treasury treasury = new Treasury(deployer, IERC20(c.acf));
        engine = new TradingEngine(
            deployer,
            IERC20(c.acf),
            treasury,
            [c.quoteSigners[0], c.quoteSigners[1]],
            [c.liquidators[0], c.liquidators[1]],
            TradingEngine.AcfPriceSource(c.priceSource, c.priceSelector, c.priceDecimals),
            [c.acfMin, c.acfMax],
            _params(),
            _leverage()
        );
        engine.setOracleParams(
            uint32(vm.envOr("REPORT_MAX_AGE_SEC", uint256(60))), uint16(vm.envOr("REPORT_MAX_SPREAD_BPS", uint256(25)))
        );
        engine.setLiquidationReportAge(uint32(vm.envOr("LIQUIDATION_REPORT_MAX_AGE_SEC", uint256(15))));

        // Must match backend/src/common/assets.ts. Only listed assets can be bought.
        // Copper ("HG") is left out for now: its price data is ~5 minutes old. List it later with
        // setAssetTradable once a faster feed is available.
        string[73] memory codes = [
            "XAU", "XAG", "XPT", "XPD", "WTI", "EUR", "GBP", "AUD",
            "NZD", "USDJPY", "USDCHF", "USDCAD", "USDINR", "USDCNH", "USDSGD", "USDHKD",
            "USDKRW", "USDTRY", "USDZAR", "USDMXN", "USDBRL", "EURGBP", "EURJPY", "GBPJPY",
            "EURCHF", "EURAUD", "EURCAD", "GBPCHF", "AUDJPY", "CADJPY", "CHFJPY", "NZDJPY",
            "AUDNZD", "GBPAUD", "EURNZD", "AUDCAD", "USDSEK", "USDNOK", "USDPLN", "USDHUF",
            "USDCZK", "USDILS", "USDTHB", "USDIDR", "USDMYR", "USDPHP", "USDTWD", "USDCNY",
            "USDCLP", "USDCOP", "USDPEN", "USDRON", "USDEUR", "USDGBP", "USDAUD", "USDNZD",
            "XAUEUR", "XAUGBP", "XAUJPY", "XAUXAG", "BTC", "ETH", "XRP", "BNB",
            "TRX", "DOGE", "LTC", "LINK", "DOT", "NEAR", "XLM", "AVAX",
            "UNI"
        ];
        bytes32[] memory ids = new bytes32[](codes.length);
        for (uint256 i; i < codes.length; ++i) {
            ids[i] = bytes32(bytes(codes[i])); // the code as text, e.g. "XAU" (readable on explorers)
        }
        engine.setAssetTradable(ids, true);
        engine.setPriceSigners(c.priceSigners, uint8(c.threshold));
        treasury.grantRole(treasury.ENGINE_ROLE(), address(engine));

        if (c.admin != deployer) {
            // a test price source deployed here belongs to the admin too (testnets only)
            if (block.chainid != 137 && _isMock(c.priceSource, deployer)) {
                MockAcfPriceSource(c.priceSource).transferOwnership(c.admin);
            }
            treasury.grantRole(treasury.DEFAULT_ADMIN_ROLE(), c.admin);
            engine.grantRole(engine.DEFAULT_ADMIN_ROLE(), c.admin);
            engine.grantRole(engine.GUARDIAN_ROLE(), c.admin);

            treasury.renounceRole(treasury.DEFAULT_ADMIN_ROLE(), deployer);
            engine.renounceRole(engine.GUARDIAN_ROLE(), deployer);
            engine.renounceRole(engine.DEFAULT_ADMIN_ROLE(), deployer);
        }
        vm.stopBroadcast();
        treasuryAddress = address(treasury);

        console2.log("Quote key 0   ", c.quoteSigners[0]);
        console2.log("Quote key 1   ", c.quoteSigners[1]);
        console2.log("Liquidator 0  ", c.liquidators[0]);
        console2.log("Liquidator 1  ", c.liquidators[1]);
        console2.log("ACF/USD now   ", engine.acfUsdPrice());
        console2.log("Treasury     ", address(treasury));
        console2.log("TradingEngine", address(engine));
    }

    function _config() internal view returns (Config memory c) {
        bool polygon = block.chainid == 137;
        c.admin = vm.envAddress("ADMIN");
        c.quoteSigners = vm.envAddress("QUOTE_SIGNERS", ",");
        require(c.quoteSigners.length == 2, "QUOTE_SIGNERS: exactly two addresses");
        require(c.quoteSigners[0] != c.quoteSigners[1], "QUOTE_SIGNERS: the two keys must differ");
        c.liquidators = vm.envAddress("LIQUIDATORS", ",");
        require(c.liquidators.length == 2, "LIQUIDATORS: exactly two addresses");
        require(c.liquidators[0] != c.liquidators[1], "LIQUIDATORS: the two bots must differ");
        c.priceSigners = vm.envAddress("PRICE_SIGNERS", ",");
        c.threshold = vm.envOr("PRICE_THRESHOLD", uint256(c.priceSigners.length / 2 + 1));
        c.acf = vm.envOr("ACF_ADDRESS", polygon ? POLYGON_ACF : address(0));
        c.priceSource = vm.envOr("ACF_PRICE_SOURCE", polygon ? POLYGON_ACF_PRICE : address(0));
        c.priceSelector = bytes4(keccak256(bytes(vm.envOr("ACF_PRICE_FUNCTION", string("priceE18()")))));
        c.priceDecimals = uint8(vm.envOr("ACF_PRICE_DECIMALS", uint256(18)));
        c.acfMin = vm.envOr("ACF_USD_MIN", uint256(0.01e18));
        c.acfMax = vm.envOr("ACF_USD_MAX", uint256(1000e18));
    }

    function _params() internal view returns (TradingEngine.Params memory) {
        return TradingEngine.Params({
            openFeeBps: uint16(vm.envOr("OPEN_FEE_BPS", uint256(10))),
            closeFeeBps: uint16(vm.envOr("CLOSE_FEE_BPS", uint256(10))),
            minHoldTime: uint32(vm.envOr("MIN_HOLD_SEC", uint256(60)))
        });
    }

    function _leverage() internal view returns (TradingEngine.LeverageParams memory) {
        return TradingEngine.LeverageParams({
            highLeverageFrom: uint128(vm.envOr("HIGH_LEVERAGE_FROM", uint256(1000e18))),
            lowLeverage: uint8(vm.envOr("LOW_LEVERAGE", uint256(5))),
            highLeverage: uint8(vm.envOr("HIGH_LEVERAGE", uint256(10))),
            liquidationLossBps: uint16(vm.envOr("LIQUIDATION_LOSS_BPS", uint256(9500)))
        });
    }

    function _isMock(address source, address deployer) internal view returns (bool) {
        return _ownedBy(source, deployer);
    }

    function _ownedBy(address source, address who) internal view returns (bool) {
        (bool ok, bytes memory out) = source.staticcall(abi.encodeWithSignature("owner()"));
        return ok && out.length == 32 && abi.decode(out, (address)) == who;
    }
}
