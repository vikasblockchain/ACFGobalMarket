// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {AccessControlEnumerable} from "@openzeppelin/contracts/access/extensions/AccessControlEnumerable.sol";
import {EnumerableSet} from "@openzeppelin/contracts/utils/structs/EnumerableSet.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {Treasury} from "./Treasury.sol";

/// @title TradingEngine
/// @notice Long-only positions on assets (XAU, XAG, EUR, ...) priced in ACF, at 1x or with leverage.
///
///         Execution model (user sends, user pays gas):
///         1. The user asks the backend for a quote. The backend collects signed price reports and
///            signs a short-lived EIP-712 OpenQuote / CloseQuote with one of the two quote keys
///            (e.g. one per cloud; they hold no funds and pay no gas).
///         2. The user sends `open` / `close` from their own wallet and pays the POL gas.
///         3. The contract checks the caller is the quoted trader, the quote signature and deadline,
///            the price reports (the quoted price must equal their median) and the leverage rule,
///            converts the price to ACF using the live ACF/USD price from the ACF price contract,
///            and executes.
///
///         Leverage: 1x always; above that, the leverage allowed depends on the stake (see
///         LeverageParams). Profit and loss are multiplied by the leverage; a loss never exceeds
///         the stake.
///
///         Trades are measured in USD and paid in ACF: at opening the margin's USD value is
///         recorded, profit, loss and liquidation follow the asset's USD price only, and the USD
///         result is converted to ACF at the ACF/USD of the moment of selling. So ACF/USD moves
///         never change a trader's USD result. A leveraged trade whose loss reaches `liquidationLossBps` of its margin is
///         liquidated by one of the two registered liquidators (or the admin): payout 0, and the
///         whole stake stays in the Treasury.
///
///         Prices: each execution must carry reports from at least `threshold` registered price
///         signers (independent services, each with its own key and data feed). Reports must be
///         fresh and agree within `maxSpreadBps`; the contract uses their median.
///
///         ACF/USD is read live from the ACF price contract on every trade and liquidation (the
///         owner's decision). It is a spot price, so whatever moves that pool moves the ACF price
///         used here; only the [minAcfUsdPrice, maxAcfUsdPrice] bounds limit it.
contract TradingEngine is AccessControlEnumerable, Pausable, ReentrancyGuardTransient, EIP712 {
    using SafeERC20 for IERC20;
    using SafeCast for uint256;
    using EnumerableSet for EnumerableSet.Bytes32Set;
    using EnumerableSet for EnumerableSet.AddressSet;

    // ───────────────────────────── Constants ─────────────────────────
    string public constant VERSION = "1.0.0";

    /// @notice May pause. Unpause requires DEFAULT_ADMIN_ROLE.
    bytes32 public constant GUARDIAN_ROLE = keccak256("GUARDIAN_ROLE");

    uint256 public constant BPS = 10_000;

    bytes32 public constant OPEN_QUOTE_TYPEHASH = keccak256(
        "OpenQuote(address trader,bytes32 assetId,uint256 acfIn,uint256 leverage,uint256 usdPrice,uint256 nonce,uint256 deadline)"
    );
    bytes32 public constant CLOSE_QUOTE_TYPEHASH =
        keccak256("CloseQuote(address trader,uint256 tradeId,uint256 usdPrice,uint256 nonce,uint256 deadline)");
    /// @notice Signed by a price signer. `usdPrice` is asset/USD (18 dec); `observedAt` is when the
    ///         signer received the quote from its data feed (unix seconds).
    bytes32 public constant PRICE_REPORT_TYPEHASH =
        keccak256("PriceReport(bytes32 assetId,uint256 usdPrice,uint256 observedAt)");

    // Hard safety limits. They bound what even the admin can set, so a mistyped or misused
    // admin call cannot, e.g., charge a 100% fee or lock trading behind an impossible rule.
    uint256 public constant MAX_PRICE_SIGNERS = 10; // keeps price verification gas bounded
    uint256 public constant MAX_FEE_BPS = 500; // 5% per open or close
    uint256 public constant MAX_HOLD_TIME = 1 days;
    uint256 public constant MAX_LEVERAGE = 100;
    uint256 public constant MIN_REPORT_AGE = 5;
    uint256 public constant MAX_REPORT_AGE = 10 minutes;
    uint256 public constant MAX_SPREAD_BPS = 500; // 5%
    uint256 public constant MIN_LIQUIDATION_REPORT_AGE = 5;
    uint256 public constant MAX_LIQUIDATION_REPORT_AGE = 60;

    // ───────────────────────────── Types ─────────────────────────────
    enum Status {
        None,
        Open,
        Closed,
        Liquidated
    }

    /// @notice Signed by one of the two backend quote keys. Only `trader` can use it, once, before
    ///         `deadline`. `usdPrice` (asset/USD, 18 dec) must equal the median of the price reports.
    ///         `leverage` is 1, or the leverage the LeverageParams allow for this stake.
    struct OpenQuote {
        address trader;
        bytes32 assetId;
        uint256 acfIn; // stake
        uint256 leverage;
        uint256 usdPrice;
        uint256 nonce;
        uint256 deadline;
    }

    /// @notice Signed by the backend for selling the whole position `tradeId`.
    struct CloseQuote {
        address trader;
        uint256 tradeId;
        uint256 usdPrice;
        uint256 nonce;
        uint256 deadline;
    }

    struct Trade {
        address owner;
        Status status;
        uint8 leverage; // 1 = no leverage
        uint64 openedAt;
        uint64 closedAt;
        bytes32 assetId;
        uint128 acfIn; // stake in ACF (incl. open fee)
        uint128 margin; // stake minus open fee, in ACF: what is at risk (refunded as is)
        uint128 marginUsd; // the margin's USD value at opening: the trade is measured in USD from here
        uint128 units; // asset units held = marginUsd x leverage / entryUsd, 18 decimals
        uint128 entryUsd; // asset/USD at opening
        uint128 liquidationUsd; // asset/USD at or below which it is liquidated; 0 = never (1x)
        uint128 exitUsd; // asset/USD at closing
        uint128 payout; // ACF received by trader on close (0 if liquidated)
    }

    /// @notice Fees and timing. Every field can be changed by the admin within the hard limits.
    struct Params {
        uint16 openFeeBps; // on the stake
        uint16 closeFeeBps; // on what the trader receives
        uint32 minHoldTime; // seconds before a trade can be sold
    }

    /// @notice Leverage rule. A trade may use 1x, or:
    ///         - `lowLeverage`  if its stake is below `highLeverageFrom`
    ///         - `highLeverage` if its stake is `highLeverageFrom` or more
    ///         Set a leverage to 0 or 1 to switch that option off.
    struct LeverageParams {
        uint128 highLeverageFrom; // ACF, 18 decimals (default 1,000 ACF)
        uint8 lowLeverage; // default 5
        uint8 highLeverage; // default 10
        uint16 liquidationLossBps; // loss of the margin that triggers liquidation (default 9500 = 95%)
    }

    /// @notice One signer's report for the asset being traded. Pass reports sorted by signer address.
    struct SignedPrice {
        uint256 usdPrice;
        uint256 observedAt;
        bytes signature;
    }

    struct OracleParams {
        uint8 threshold; // min distinct signers per execution, a majority of the signer set
        uint32 maxReportAge; // seconds
        uint16 maxSpreadBps; // max (highest - lowest) / lowest across the submitted reports
        uint32 maxLiquidationReportAge; // seconds; stricter, so a brief dip can't be used once it's over
    }

    /// @notice Where the ACF/USD price is read on every trade: `source.selector()` must return a
    ///         single uint256 with `decimals` decimals (no arguments), e.g. priceE18() with 18.
    struct AcfPriceSource {
        address source;
        bytes4 selector;
        uint8 decimals;
    }

    /// @notice Running totals for the admin dashboard. All ACF amounts are 18-decimal.
    struct Stats {
        uint64 openTrades; // currently open
        uint64 tradesOpened; // all time
        uint64 tradesClosed; // sold by the trader
        uint64 tradesLiquidated;
        uint64 tradesRefunded; // admin refunds
        uint128 volume; // total stake ever opened
        uint128 feesCollected; // open + close fees (they stay in the Treasury)
        uint128 paidOut; // total ACF paid to traders (sells + refunds)
        uint128 liquidatedStake; // stakes kept by the Treasury through liquidation
    }

    // ───────────────────────────── Storage ───────────────────────────
    /// @notice The token trades are staked and paid in. Replaceable together with a Treasury holding
    ///         the new token (`setAcfTokenAndTreasury`), e.g. when a new ACF token is launched.
    IERC20 public acf;
    /// @notice Where stakes go and payouts come from. Replaceable by the admin at any time
    ///         (`setTreasury`). Positions are stored here in the engine, so a switch loses no data.
    Treasury public treasury;

    /// @notice Every setting in one call, for the admin panel (`getConfig`).
    struct Config {
        string version;
        address acf;
        address treasury;
        bool paused;
        Params params;
        LeverageParams leverage;
        OracleParams oracle;
        AcfPriceSource acfPriceSource;
        uint256 minAcfUsdPrice;
        uint256 maxAcfUsdPrice;
        uint256 acfUsdPrice; // 0 if the ACF price contract fails or is out of bounds right now
        address[2] quoteSigners;
        address[2] liquidators;
        address[] priceSigners;
        uint256 assetCount;
        uint256 blacklistCount;
        uint256 nextTradeId;
        Stats stats;
    }

    Params public params;
    LeverageParams public leverageParams;
    OracleParams public oracle;

    AcfPriceSource public acfPriceSource;
    /// @notice Sanity bounds (18 decimals). A reading outside them stops trading instead of mispricing it.
    uint256 public minAcfUsdPrice;
    uint256 public maxAcfUsdPrice;

    /// @dev The two backend quote keys (e.g. AWS KMS and GCP KMS); either may sign a quote.
    address private _quoteSigner0;
    address private _quoteSigner1;
    /// @dev The two liquidation bots (e.g. one per cloud); either may liquidate, as may the admin.
    address private _liquidator0;
    address private _liquidator1;

    /// @notice Blacklisted wallets cannot buy, sell or refund until the admin removes them.
    mapping(address account => bool) public isBlacklisted;

    /// @notice Assets open for new buys. Open trades on a delisted asset can still be sold.
    mapping(bytes32 assetId => bool) public isTradable;
    /// @dev Every asset ever listed or delisted, so the dashboard can list them (`getAssets`).
    EnumerableSet.Bytes32Set private _assets;
    /// @dev Currently blacklisted wallets, so the dashboard can list them (`getBlacklist`).
    EnumerableSet.AddressSet private _blacklist;

    Stats public stats;
    /// @notice Total ACF staked in open trades per asset. For monitoring only: there is no limit.
    mapping(bytes32 assetId => uint256) public openInterest;

    mapping(address signer => bool) public isPriceSigner;
    address[] private _priceSigners;

    mapping(address trader => mapping(uint256 nonce => bool)) public nonceUsed;

    uint256 public nextTradeId = 1;
    mapping(uint256 tradeId => Trade) private _trades;
    mapping(address user => uint256[]) private _userTrades;

    // ───────────────────────────── Events / errors ───────────────────
    event TradeOpened(
        uint256 indexed tradeId,
        address indexed owner,
        bytes32 indexed assetId,
        uint256 acfIn,
        uint256 leverage,
        uint256 units,
        uint256 entryUsd,
        uint256 acfUsdPrice,
        uint256 fee,
        uint256 marginUsd,
        uint256 liquidationUsd,
        uint256 nonce
    );
    event TradeClosed(
        uint256 indexed tradeId,
        address indexed owner,
        bytes32 indexed assetId,
        uint256 leverage,
        uint256 margin,
        uint256 exitUsd,
        uint256 acfUsdPrice,
        uint256 payout,
        int256 pnl,
        uint256 fee,
        uint256 nonce
    );
    event TradeLiquidated(
        uint256 indexed tradeId,
        address indexed owner,
        bytes32 indexed assetId,
        uint256 acfIn,
        uint256 exitUsd,
        uint256 acfUsdPrice,
        address liquidator
    );
    event TradeRefunded(uint256 indexed tradeId, address indexed owner, uint256 amount);
    event NonceCancelled(address indexed trader, uint256 nonce);
    event ParamsSet(Params params);
    event LeverageParamsSet(LeverageParams params);
    event AssetTradableSet(bytes32 indexed assetId, bool tradable);
    event AcfPriceSourceSet(address indexed source, bytes4 selector, uint8 decimals);
    event AcfPriceBoundsSet(uint256 minPrice, uint256 maxPrice);
    event BlacklistUpdated(address indexed account, bool blacklisted);
    event TreasuryChanged(address indexed oldTreasury, address indexed newTreasury);
    event AcfTokenChanged(address indexed oldToken, address indexed newToken);
    /// @notice A quote key was replaced (alerting: this should only happen during planned rotation).
    event QuoteSignerUpdated(uint8 indexed slot, address indexed oldSigner, address indexed newSigner);
    event LiquidatorUpdated(uint8 indexed slot, address indexed oldLiquidator, address indexed newLiquidator);
    /// @notice Emitted once at deployment, so the token, Treasury and version are in the event log.
    event EngineDeployed(address indexed acf, address indexed treasury, string version);
    /// @notice One per signer whenever the set changes (true = added, false = removed), so
    ///         monitoring can filter on a single signer address.
    event PriceSignerUpdated(address indexed signer, bool active);
    event PriceSignersSet(address[] signers, uint8 threshold);
    event OracleParamsSet(uint32 maxReportAge, uint16 maxSpreadBps);
    event LiquidationReportAgeSet(uint32 maxLiquidationReportAge);

    // Every error names what went wrong and carries the values needed to understand it. The
    // backend and app translate them into user messages (see docs/ERRORS.md).

    // ── buying and selling ──
    /// @dev The asset is not listed for new buys (never listed, or delisted by the admin).
    error AssetNotTradable(bytes32 assetId);
    /// @dev The stake buys zero units at this price (far too small).
    error TradeTooSmall(uint256 acfIn);
    /// @dev This leverage is not offered for a stake of this size.
    error LeverageNotAllowed(uint256 leverage, uint256 acfIn);
    /// @dev ACF/USD moved after the quote: the asset now costs more ACF than the user accepted.
    error EntryPriceAboveLimit(uint256 entryPrice, uint256 maxEntryPrice);
    /// @dev ACF/USD moved after the quote: the user would receive less than they accepted.
    error PayoutBelowMinimum(uint256 payout, uint256 minPayout);
    /// @dev The quote was sent after its deadline (it is only valid for a few seconds).
    error QuoteExpired(uint256 deadline, uint256 currentTime);
    /// @dev A quote's deadline is further ahead than the price-report age allows (backend bug).
    error QuoteDeadlineTooFar(uint256 deadline, uint256 maxDeadline);
    /// @dev A quote can only be used by the wallet it was issued for.
    error NotQuotedTrader(address caller, address trader);
    /// @dev The quote signature is malformed.
    error InvalidQuoteSignature();
    /// @dev The quote was not signed by one of the two current quote keys (not from our backend).
    error InvalidQuoteSigner(address signer);
    /// @dev The quoted price is not the median of the signed price reports.
    error QuotePriceMismatch(uint256 quoted, uint256 reported);
    /// @dev This quote was already used, or the user cancelled it.
    error NonceAlreadyUsed(address trader, uint256 nonce);
    /// @dev Only the trade's owner can sell or refund it.
    error NotTradeOwner(uint256 tradeId, address caller, address owner);
    /// @dev The trade does not exist, or was already sold, liquidated or refunded.
    error TradeNotOpen(uint256 tradeId, Status status);
    /// @dev The trade can only be sold after the minimum hold time.
    error HoldTimeNotElapsed(uint256 tradeId, uint256 availableAt);
    /// @dev The new Treasury holds a different token than the new ACF token.
    error TokenTreasuryMismatch(address token, address treasuryToken);
    /// @dev The wallet is blacklisted: it cannot buy, sell or refund.
    error AccountBlacklisted(address account);
    /// @dev Only the two registered liquidation bots or the admin can liquidate.
    error NotLiquidator(address caller);

    // ── prices ──
    /// @dev A price of zero (from a price report or after converting to ACF).
    error ZeroPrice();
    /// @dev The ACF price contract call failed or returned nothing.
    error AcfPriceUnavailable(address source);
    /// @dev The ACF price is outside the admin's safety range, so trading stops.
    error AcfPriceOutOfBounds(uint256 price, uint256 minPrice, uint256 maxPrice);
    /// @dev Fewer valid price reports than the required number of signers.
    error NotEnoughPriceReports(uint256 given, uint256 required);
    /// @dev Price report number `index` has a malformed signature.
    error InvalidPriceReportSignature(uint256 index);
    /// @dev A price report was signed by a key that is not a registered price signer.
    error UnknownPriceSigner(address signer);
    /// @dev Price reports must be ordered by signer address, each signer once (report `index`).
    error PriceSignersNotSorted(uint256 index);
    /// @dev A price report is older than allowed (`maxAge` seconds).
    error PriceReportStale(uint256 observedAt, uint256 maxAge);
    /// @dev A price report is dated further ahead than the report age allows (signer clock very wrong).
    error PriceReportFromFuture(uint256 observedAt);
    /// @dev The signers' prices are further apart than the allowed spread.
    error PriceReportsDisagree(uint256 lowest, uint256 highest);

    // ── admin settings ──
    /// @dev An address that must be set is the zero address.
    error ZeroAddress();
    /// @dev An asset id that must be set is zero.
    error ZeroAssetId();
    /// @dev The same address twice where two different ones are required (e.g. both slots).
    error DuplicateAddress(address account);
    /// @dev Only slots 0 and 1 exist.
    error InvalidSlot(uint8 slot);
    /// @dev A fee above the hard limit.
    error FeeTooHigh(uint256 feeBps, uint256 maxFeeBps);
    /// @dev A minimum hold time above the hard limit.
    error HoldTimeTooLong(uint256 holdTime, uint256 maxHoldTime);
    /// @dev A leverage above the hard limit.
    error LeverageTooHigh(uint256 leverage, uint256 maxLeverage);
    /// @dev The liquidation loss level must be between 0.01% and 99.99%.
    error InvalidLiquidationLoss(uint256 lossBps);
    /// @dev A price-report age outside the allowed range.
    error ReportAgeOutOfRange(uint256 age, uint256 minAge, uint256 maxAge);
    /// @dev A signer-agreement spread of 0 or above the hard limit.
    error SpreadOutOfRange(uint256 spreadBps, uint256 maxSpreadBps);
    /// @dev ACF price bounds must have 0 < min < max.
    error InvalidAcfPriceBounds(uint256 minPrice, uint256 maxPrice);
    /// @dev The ACF price source must be a deployed contract.
    error NotAContract(address account);
    /// @dev The ACF price source's decimals must be 36 or fewer.
    error DecimalsTooLarge(uint8 decimals);
    /// @dev 1–10 signers with a threshold that is a strict majority of them.
    error InvalidSignerSet(uint256 count, uint256 threshold);

    constructor(
        address admin,
        IERC20 acf_,
        Treasury treasury_,
        address[2] memory quoteSigners_,
        address[2] memory liquidators_,
        AcfPriceSource memory acfSource,
        uint256[2] memory acfUsdBounds, // [min, max], 18 decimals
        Params memory p,
        LeverageParams memory lp
    ) EIP712("ACF Trading", "1") {
        if (admin == address(0) || address(acf_) == address(0) || address(treasury_) == address(0)) {
            revert ZeroAddress();
        }
        acf = acf_;
        treasury = treasury_;
        emit EngineDeployed(address(acf_), address(treasury_), VERSION);
        emit TreasuryChanged(address(0), address(treasury_));
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(GUARDIAN_ROLE, admin);
        _setQuoteSigner(0, quoteSigners_[0]);
        _setQuoteSigner(1, quoteSigners_[1]);
        _setLiquidator(0, liquidators_[0]);
        _setLiquidator(1, liquidators_[1]);
        _setAcfPriceBounds(acfUsdBounds[0], acfUsdBounds[1]);
        _setAcfPriceSource(acfSource.source, acfSource.selector, acfSource.decimals);
        _setParams(p);
        _setLeverageParams(lp);
        _setOracleParams(60, 25); // reports at most 60s old, agreeing within 0.25%
        _setLiquidationReportAge(15); // liquidations need prices at most 15s old
    }

    // ───────────────────────────── Trading ───────────────────────────

    /// @notice Buy. Sent by the trader, who pays the gas. `maxEntryPrice` (asset price in ACF,
    ///         18 dec) protects against the ACF/USD price moving between quote and execution.
    function open(OpenQuote calldata q, bytes calldata quoteSig, SignedPrice[] calldata prices, uint256 maxEntryPrice)
        external
        nonReentrant
        whenNotPaused
        returns (uint256 tradeId)
    {
        if (msg.sender != q.trader) revert NotQuotedTrader(msg.sender, q.trader);
        if (block.timestamp > q.deadline) revert QuoteExpired(q.deadline, block.timestamp);
        uint256 maxDeadline = block.timestamp + oracle.maxReportAge;
        if (q.deadline > maxDeadline) revert QuoteDeadlineTooFar(q.deadline, maxDeadline);
        _notBlacklisted(q.trader);
        _useNonce(q.trader, q.nonce);
        _verifyQuote(_hashOpen(q), quoteSig);

        bytes32 assetId = q.assetId;
        if (!isTradable[assetId]) revert AssetNotTradable(assetId);
        uint256 acfIn = q.acfIn; // any size: no minimum or maximum
        uint256 lev = q.leverage;
        if (!leverageAllowed(acfIn, lev)) revert LeverageNotAllowed(lev, acfIn);

        uint256 usdPrice = _quotedPrice(assetId, q.usdPrice, prices);
        uint256 acfUsd = acfUsdPrice();
        uint256 entryAcf = usdPrice * 1e18 / acfUsd; // the asset priced in ACF: the user's slippage guard
        if (entryAcf == 0) revert ZeroPrice();
        if (entryAcf > maxEntryPrice) revert EntryPriceAboveLimit(entryAcf, maxEntryPrice);

        uint256 fee = acfIn * params.openFeeBps / BPS;
        uint256 margin = acfIn - fee;
        uint256 marginUsd = margin * acfUsd / 1e18;
        uint256 units = marginUsd * lev * 1e18 / usdPrice;
        if (units == 0) revert TradeTooSmall(acfIn); // too small to buy any units at this price
        uint256 liqUsd = liquidationPriceFor(usdPrice, lev);

        // effects
        tradeId = nextTradeId++;
        openInterest[assetId] += acfIn;
        _trades[tradeId] = Trade({
            owner: q.trader,
            status: Status.Open,
            leverage: uint8(lev),
            openedAt: uint64(block.timestamp),
            closedAt: 0,
            assetId: assetId,
            acfIn: acfIn.toUint128(),
            margin: margin.toUint128(),
            marginUsd: marginUsd.toUint128(),
            units: units.toUint128(),
            entryUsd: usdPrice.toUint128(),
            liquidationUsd: liqUsd.toUint128(),
            exitUsd: 0,
            payout: 0
        });
        _userTrades[q.trader].push(tradeId);
        Stats storage st = stats;
        ++st.openTrades;
        ++st.tradesOpened;
        st.volume += acfIn.toUint128();
        st.feesCollected += fee.toUint128();

        // interaction: stake straight to the Treasury (the open fee stays there). msg.sender is
        // q.trader (checked first), so only the caller's own ACF can ever be taken.
        acf.safeTransferFrom(msg.sender, address(treasury), acfIn);
        treasury.recordStake(tradeId, msg.sender, assetId, acfIn);

        emit TradeOpened(
            tradeId, q.trader, assetId, acfIn, lev, units, usdPrice, acfUsd, fee, marginUsd, liqUsd, q.nonce
        );
    }

    /// @notice Sell the whole position. Sent by the trader, who pays the gas. `minPayout` is the
    ///         least ACF the trader accepts after fees.
    function close(CloseQuote calldata q, bytes calldata quoteSig, SignedPrice[] calldata prices, uint256 minPayout)
        external
        nonReentrant
        whenNotPaused
        returns (uint256 payout)
    {
        if (msg.sender != q.trader) revert NotQuotedTrader(msg.sender, q.trader);
        if (block.timestamp > q.deadline) revert QuoteExpired(q.deadline, block.timestamp);
        uint256 maxDeadline = block.timestamp + oracle.maxReportAge;
        if (q.deadline > maxDeadline) revert QuoteDeadlineTooFar(q.deadline, maxDeadline);
        _notBlacklisted(q.trader);
        _useNonce(q.trader, q.nonce);
        _verifyQuote(_hashClose(q), quoteSig);

        Trade storage t = _trades[q.tradeId];
        if (t.status != Status.Open) revert TradeNotOpen(q.tradeId, t.status);
        if (t.owner != q.trader) revert NotTradeOwner(q.tradeId, q.trader, t.owner);
        uint256 availableAt = uint256(t.openedAt) + params.minHoldTime;
        if (block.timestamp < availableAt) revert HoldTimeNotElapsed(q.tradeId, availableAt);

        uint256 usdPrice = _quotedPrice(t.assetId, q.usdPrice, prices);
        uint256 acfUsd = acfUsdPrice();
        uint256 fee;
        (payout, fee) = computePayout(t.units, usdPrice, t.marginUsd, t.leverage, acfUsd, params.closeFeeBps);
        if (payout < minPayout) revert PayoutBelowMinimum(payout, minPayout);

        // effects
        t.status = Status.Closed;
        t.closedAt = uint64(block.timestamp);
        t.exitUsd = usdPrice.toUint128();
        t.payout = payout.toUint128();
        openInterest[t.assetId] -= t.acfIn;
        Stats storage st = stats;
        --st.openTrades;
        ++st.tradesClosed;
        st.feesCollected += fee.toUint128();
        st.paidOut += payout.toUint128();

        // interaction: reverts with InsufficientTreasuryBalance if the Treasury can't pay
        treasury.pay(q.trader, payout, q.tradeId, t.assetId, 1); // 1 = sell

        emit TradeClosed(
            q.tradeId,
            q.trader,
            t.assetId,
            t.leverage,
            t.margin,
            usdPrice,
            acfUsd,
            payout,
            int256(payout) - int256(uint256(t.acfIn)),
            fee,
            q.nonce
        );
    }

    // ───────────────────────────── Liquidation ───────────────────────

    /// @notice Liquidate leveraged trades on `assetId` whose loss has reached the liquidation level
    ///         at the verified price. Only the two registered liquidators or the admin. Trades that
    ///         are not open, are on another asset, are 1x, or are not at their liquidation price are
    ///         skipped, not reverted, so one stale id never blocks a batch. Liquidated trades pay 0:
    ///         the whole stake stays in the Treasury. Needs no backend quote.
    /// @return liquidated how many trades were liquidated
    function liquidate(bytes32 assetId, uint256[] calldata tradeIds, SignedPrice[] calldata prices)
        external
        nonReentrant
        whenNotPaused
        returns (uint256 liquidated)
    {
        if (!isLiquidator(msg.sender) && !hasRole(DEFAULT_ADMIN_ROLE, msg.sender)) {
            revert NotLiquidator(msg.sender);
        }
        // stricter age than for trades: the bot sends at once, and an old dip must not count
        uint256 usdPrice = _verifyPrices(assetId, prices, oracle.maxLiquidationReportAge);
        // liquidation depends on the asset's USD price only; ACF/USD is just recorded (0 if unavailable)
        uint256 acfUsd;
        try this.acfUsdPrice() returns (uint256 p) {
            acfUsd = p;
        } catch {}

        uint256 stakeKept = 0;
        for (uint256 i; i < tradeIds.length; ++i) {
            Trade storage t = _trades[tradeIds[i]];
            if (t.status != Status.Open || t.assetId != assetId || t.leverage <= 1) continue;
            if (usdPrice > t.liquidationUsd) continue;
            t.status = Status.Liquidated;
            t.closedAt = uint64(block.timestamp);
            t.exitUsd = usdPrice.toUint128();
            t.payout = 0;
            openInterest[assetId] -= t.acfIn;
            stakeKept += t.acfIn;
            ++liquidated;
            emit TradeLiquidated(tradeIds[i], t.owner, assetId, t.acfIn, usdPrice, acfUsd, msg.sender);
        }
        if (liquidated > 0) {
            Stats storage st = stats;
            st.openTrades -= uint64(liquidated);
            st.tradesLiquidated += uint64(liquidated);
            st.liquidatedStake += stakeKept.toUint128();
        }
    }

    // ───────────────────────────── Trader (direct) ───────────────────

    /// @notice Invalidate a quote that has not been used yet.
    function cancelNonce(uint256 nonce) external {
        _useNonce(msg.sender, nonce);
        emit NonceCancelled(msg.sender, nonce);
    }

    /// @notice Admin "refund everything" button: closes the given open trades at their buy price (no
    ///         profit or loss; each owner gets their margin = stake minus the open fee) and pays them
    ///         from the Treasury. Only the admin can refund: traders cannot refund themselves, so
    ///         nobody can refund their losing trades while keeping the winning ones. Works paused or
    ///         not. Skips trades that are not open and owners who
    ///         are blacklisted. Reverts as a whole if the Treasury can't cover the batch.
    /// @return refunded how many trades were refunded; total the ACF paid out
    function adminRefund(uint256[] calldata tradeIds)
        external
        onlyRole(DEFAULT_ADMIN_ROLE)
        nonReentrant
        returns (uint256 refunded, uint256 total)
    {
        for (uint256 i; i < tradeIds.length; ++i) {
            Trade storage t = _trades[tradeIds[i]];
            if (t.status != Status.Open || isBlacklisted[t.owner]) continue;
            total += _refund(tradeIds[i], t, 3); // 3 = admin refund
            ++refunded;
        }
    }

    /// @dev Closes `t` at its entry price and pays the margin to its owner.
    function _refund(uint256 tradeId, Trade storage t, uint8 kind) internal returns (uint256 amount) {
        amount = t.margin;
        t.status = Status.Closed;
        t.closedAt = uint64(block.timestamp);
        t.exitUsd = t.entryUsd;
        t.payout = amount.toUint128();
        openInterest[t.assetId] -= t.acfIn;
        Stats storage st = stats;
        --st.openTrades;
        ++st.tradesRefunded;
        st.paidOut += amount.toUint128();

        address owner = t.owner;
        treasury.pay(owner, amount, tradeId, t.assetId, kind);
        emit TradeRefunded(tradeId, owner, amount);
    }

    // ───────────────────────────── Views ─────────────────────────────

    function getTrade(uint256 tradeId) external view returns (Trade memory) {
        return _trades[tradeId];
    }

    /// @notice Every setting and the platform totals in one call (admin panel).
    function getConfig() external view returns (Config memory c) {
        c.version = VERSION;
        c.acf = address(acf);
        c.treasury = address(treasury);
        c.paused = paused();
        c.params = params;
        c.leverage = leverageParams;
        c.oracle = oracle;
        c.acfPriceSource = acfPriceSource;
        c.minAcfUsdPrice = minAcfUsdPrice;
        c.maxAcfUsdPrice = maxAcfUsdPrice;
        try this.acfUsdPrice() returns (uint256 p) {
            c.acfUsdPrice = p;
        } catch {}
        c.quoteSigners = [_quoteSigner0, _quoteSigner1];
        c.liquidators = [_liquidator0, _liquidator1];
        c.priceSigners = _priceSigners;
        c.assetCount = _assets.length();
        c.blacklistCount = _blacklist.length();
        c.nextTradeId = nextTradeId;
        c.stats = stats;
    }

    /// @notice Trades with ids `fromId` .. `fromId + count - 1` (stops at the last trade). Trade `i`
    ///         of the result has id `fromId + i` (from 1 when `fromId` is 0). Used by the admin panel
    ///         and the liquidation bot to read every trade without a backend.
    function getTrades(uint256 fromId, uint256 count) external view returns (Trade[] memory trades) {
        uint256 next = nextTradeId;
        if (fromId == 0) fromId = 1;
        if (fromId >= next) return new Trade[](0);
        uint256 end = count >= next - fromId ? next : fromId + count;
        trades = new Trade[](end - fromId);
        for (uint256 id = fromId; id < end; ++id) {
            trades[id - fromId] = _trades[id];
        }
    }

    /// @notice A user's trades with their ids, oldest first (paginated).
    function getUserTrades(address user, uint256 offset, uint256 limit)
        external
        view
        returns (uint256[] memory ids, Trade[] memory trades)
    {
        uint256[] storage all = _userTrades[user];
        if (offset >= all.length) return (new uint256[](0), new Trade[](0));
        uint256 end = limit >= all.length - offset ? all.length : offset + limit;
        ids = new uint256[](end - offset);
        trades = new Trade[](end - offset);
        for (uint256 i = offset; i < end; ++i) {
            ids[i - offset] = all[i];
            trades[i - offset] = _trades[all[i]];
        }
    }

    /// @notice Every asset ever listed or delisted, with its status and current open interest.
    function getAssets()
        external
        view
        returns (bytes32[] memory ids, bool[] memory tradable, uint256[] memory openInterests)
    {
        ids = _assets.values();
        tradable = new bool[](ids.length);
        openInterests = new uint256[](ids.length);
        for (uint256 i; i < ids.length; ++i) {
            tradable[i] = isTradable[ids[i]];
            openInterests[i] = openInterest[ids[i]];
        }
    }

    /// @notice Currently blacklisted wallets, paginated.
    function getBlacklist(uint256 offset, uint256 limit) external view returns (address[] memory accounts) {
        uint256 n = _blacklist.length();
        if (offset >= n) return new address[](0);
        uint256 end = limit >= n - offset ? n : offset + limit;
        accounts = new address[](end - offset);
        for (uint256 i = offset; i < end; ++i) {
            accounts[i - offset] = _blacklist.at(i);
        }
    }

    function blacklistCount() external view returns (uint256) {
        return _blacklist.length();
    }

    function getUserTradeCount(address user) external view returns (uint256) {
        return _userTrades[user].length;
    }

    /// @notice A user's trade ids, oldest first (paginated). With details: `getUserTrades`.
    function getUserTradeIds(address user, uint256 offset, uint256 limit) external view returns (uint256[] memory ids) {
        uint256[] storage all = _userTrades[user];
        if (offset >= all.length) return new uint256[](0);
        uint256 end = limit >= all.length - offset ? all.length : offset + limit;
        ids = new uint256[](end - offset);
        for (uint256 i = offset; i < end; ++i) {
            ids[i - offset] = all[i];
        }
    }

    /// @notice Whether a stake of `acfIn` may use `lev`x leverage: 1x always, otherwise the
    ///         low or high leverage depending on the stake (see LeverageParams).
    function leverageAllowed(uint256 acfIn, uint256 lev) public view returns (bool) {
        if (lev == 1) return true;
        LeverageParams memory lp = leverageParams;
        uint256 allowed = acfIn < lp.highLeverageFrom ? lp.lowLeverage : lp.highLeverage;
        return lev > 1 && lev == allowed;
    }

    /// @notice Asset/USD price at which a trade opened at `entryPrice` (asset/USD) with `lev`x
    ///         leverage is liquidated: where its loss equals `liquidationLossBps` of the margin. 0 for 1x.
    ///         e.g. 95%: 5x -> entry x 0.81 (-19%), 10x -> entry x 0.905 (-9.5%).
    function liquidationPriceFor(uint256 entryPrice, uint256 lev) public view returns (uint256) {
        if (lev <= 1) return 0;
        uint256 levBps = lev * BPS;
        return entryPrice * (levBps - leverageParams.liquidationLossBps) / levBps;
    }

    /// @notice Convert an asset/USD price to asset/ACF (both 18 decimals).
    function toAcfPrice(uint256 usdPrice) public view returns (uint256) {
        return usdPrice * 1e18 / acfUsdPrice();
    }

    /// @notice Live ACF/USD (18 decimals) from the ACF price contract. Reverts if the contract
    ///         fails or the reading is outside [minAcfUsdPrice, maxAcfUsdPrice], which pauses trading.
    function acfUsdPrice() public view returns (uint256 price) {
        AcfPriceSource memory s = acfPriceSource;
        (bool ok, bytes memory data) = s.source.staticcall(abi.encodeWithSelector(s.selector));
        if (!ok || data.length < 32) revert AcfPriceUnavailable(s.source);
        uint256 raw = abi.decode(data, (uint256));
        price = s.decimals <= 18 ? raw * 10 ** (18 - s.decimals) : raw / 10 ** (s.decimals - 18);
        if (price == 0 || price < minAcfUsdPrice || price > maxAcfUsdPrice) {
            revert AcfPriceOutOfBounds(price, minAcfUsdPrice, maxAcfUsdPrice);
        }
    }

    /// @notice EIP-712 digests the quote signer signs. Exposed for backend tooling and tests.
    function hashOpenQuote(OpenQuote calldata q) external view returns (bytes32) {
        return _hashOpen(q);
    }

    function hashCloseQuote(CloseQuote calldata q) external view returns (bytes32) {
        return _hashClose(q);
    }

    /// @notice EIP-712 digest a price signer signs.
    function hashPriceReport(bytes32 assetId, uint256 usdPrice, uint256 observedAt) public view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(PRICE_REPORT_TYPEHASH, assetId, usdPrice, observedAt)));
    }

    function getPriceSigners() external view returns (address[] memory) {
        return _priceSigners;
    }

    /// @notice The two quote keys, by slot (for the admin panel and monitoring).
    function quoteSigners() external view returns (address slot0, address slot1) {
        return (_quoteSigner0, _quoteSigner1);
    }

    /// @notice Whether `account` is one of the two quote keys.
    function isQuoteSigner(address account) public view returns (bool) {
        return account != address(0) && (account == _quoteSigner0 || account == _quoteSigner1);
    }

    /// @notice The two liquidation bots, by slot.
    function liquidators() external view returns (address slot0, address slot1) {
        return (_liquidator0, _liquidator1);
    }

    /// @notice Whether `account` is one of the two liquidation bots.
    function isLiquidator(address account) public view returns (bool) {
        return account != address(0) && (account == _liquidator0 || account == _liquidator1);
    }

    /// @notice Checks signed price reports and returns their median (asset/USD, 18 decimals).
    ///         Reverts unless there are at least `threshold` reports, from distinct registered
    ///         signers (sorted by address), each fresh, all within `maxSpreadBps` of each other.
    function verifyPrices(bytes32 assetId, SignedPrice[] calldata reports) public view returns (uint256) {
        return _verifyPrices(assetId, reports, oracle.maxReportAge);
    }

    function _verifyPrices(bytes32 assetId, SignedPrice[] calldata reports, uint256 maxAge)
        internal
        view
        returns (uint256)
    {
        OracleParams memory o = oracle;
        uint256 n = reports.length;
        if (o.threshold == 0 || n < o.threshold) revert NotEnoughPriceReports(n, o.threshold);

        uint256[] memory prices = new uint256[](n);
        address prev = address(0); // signers must be strictly ascending, so the first must be > 0
        for (uint256 i; i < n; ++i) {
            SignedPrice calldata rep = reports[i];
            if (rep.usdPrice == 0) revert ZeroPrice();
            // a report may be dated ahead by at most its own age limit: no clock settings to manage,
            // but a faulty signer still can't sign a report that never expires
            if (rep.observedAt > block.timestamp + maxAge) revert PriceReportFromFuture(rep.observedAt);
            if (rep.observedAt + maxAge < block.timestamp) revert PriceReportStale(rep.observedAt, maxAge);

            (address signer, ECDSA.RecoverError err,) =
                ECDSA.tryRecover(hashPriceReport(assetId, rep.usdPrice, rep.observedAt), rep.signature);
            if (err != ECDSA.RecoverError.NoError) revert InvalidPriceReportSignature(i);
            if (!isPriceSigner[signer]) revert UnknownPriceSigner(signer);
            if (signer <= prev) revert PriceSignersNotSorted(i); // also rejects the same signer twice
            prev = signer;

            // insertion sort, n <= MAX_PRICE_SIGNERS
            uint256 v = rep.usdPrice;
            uint256 j = i;
            while (j > 0 && prices[j - 1] > v) {
                prices[j] = prices[j - 1];
                --j;
            }
            prices[j] = v;
        }

        uint256 lo = prices[0];
        uint256 hi = prices[n - 1];
        if ((hi - lo) * BPS > lo * o.maxSpreadBps) revert PriceReportsDisagree(lo, hi);
        return n % 2 == 1 ? prices[n / 2] : (prices[n / 2 - 1] + prices[n / 2]) / 2;
    }

    // ───────────────────────────── Admin ─────────────────────────────

    /// @notice Fees and minimum hold time.
    function setParams(Params calldata p) external onlyRole(DEFAULT_ADMIN_ROLE) {
        _setParams(p);
    }

    /// @notice Leverage tiers and the liquidation level. Applies to new trades; open trades keep
    ///         the leverage and liquidation price they were opened with.
    function setLeverageParams(LeverageParams calldata lp) external onlyRole(DEFAULT_ADMIN_ROLE) {
        _setLeverageParams(lp);
    }

    /// @notice List (true) or delist (false) assets. An asset id is its code as text, right-padded
    ///         to 32 bytes (e.g. "XAG" = 0x584147…00), so explorers show it as "XAG". Delisting stops new
    ///         buys only; open trades on the asset can still be sold or liquidated.
    function setAssetTradable(bytes32[] calldata assetIds, bool tradable) external onlyRole(DEFAULT_ADMIN_ROLE) {
        for (uint256 i; i < assetIds.length; ++i) {
            if (assetIds[i] == bytes32(0)) revert ZeroAssetId();
            isTradable[assetIds[i]] = tradable;
            _assets.add(assetIds[i]);
            emit AssetTradableSet(assetIds[i], tradable);
        }
    }

    /// @notice Point at the ACF/USD price contract. The new source must answer within the bounds now.
    function setAcfPriceSource(address source, bytes4 selector, uint8 decimals) external onlyRole(DEFAULT_ADMIN_ROLE) {
        _setAcfPriceSource(source, selector, decimals);
    }

    /// @notice Sanity bounds for ACF/USD (18 decimals).
    function setAcfPriceBounds(uint256 minPrice, uint256 maxPrice) external onlyRole(DEFAULT_ADMIN_ROLE) {
        _setAcfPriceBounds(minPrice, maxPrice);
        acfUsdPrice(); // the current reading must still be valid
    }

    /// @notice Replace quote key `slot` (0 or 1), e.g. when a cloud account or key is lost or leaked.
    ///         The other key keeps working meanwhile, so trading never stops.
    function setQuoteSigner(uint8 slot, address newSigner) external onlyRole(DEFAULT_ADMIN_ROLE) {
        _setQuoteSigner(slot, newSigner);
    }

    /// @notice Replace liquidation bot `slot` (0 or 1). The other bot keeps working meanwhile.
    function setLiquidator(uint8 slot, address newLiquidator) external onlyRole(DEFAULT_ADMIN_ROLE) {
        _setLiquidator(slot, newLiquidator);
    }

    /// @notice Switch to a new Treasury at any time, immediately (no pause, no checks), e.g. the
    ///         moment anything suspicious is seen. Open trades are kept and are paid from the new
    ///         Treasury. The admin is responsible for pointing at a real Treasury for the same ACF
    ///         that has granted ENGINE_ROLE to this engine; otherwise sells fail and new stakes go to
    ///         that address until the admin switches again. Remaining ACF in the old Treasury is
    ///         moved separately (old Treasury `withdraw`).
    /// @notice Switch to a new ACF token and a Treasury that holds it, in one step (so the two can never
    ///         mismatch), e.g. after launching a new token. New stakes go to the new Treasury in the new
    ///         token; OPEN trades are paid out in the new token at 1 old ACF = 1 new token. For any other
    ///         ratio, refund open trades first (`adminRefund`). The new Treasury must grant ENGINE_ROLE
    ///         to this engine and be funded; update the ACF price source too if the price differs.
    function setAcfTokenAndTreasury(IERC20 newAcf, Treasury newTreasury) external onlyRole(DEFAULT_ADMIN_ROLE) {
        if (address(newAcf) == address(0) || address(newTreasury) == address(0)) revert ZeroAddress();
        address treasuryToken = address(newTreasury.acf());
        if (treasuryToken != address(newAcf)) revert TokenTreasuryMismatch(address(newAcf), treasuryToken);
        emit AcfTokenChanged(address(acf), address(newAcf));
        emit TreasuryChanged(address(treasury), address(newTreasury));
        acf = newAcf;
        treasury = newTreasury;
    }

    function setTreasury(Treasury newTreasury) external onlyRole(DEFAULT_ADMIN_ROLE) {
        if (address(newTreasury) == address(0)) revert ZeroAddress();
        emit TreasuryChanged(address(treasury), address(newTreasury));
        treasury = newTreasury;
    }

    /// @notice Block (or unblock) wallets from buying, selling and refunding.
    function setBlacklisted(address[] calldata accounts, bool blacklisted) external onlyRole(DEFAULT_ADMIN_ROLE) {
        for (uint256 i; i < accounts.length; ++i) {
            if (accounts[i] == address(0)) revert ZeroAddress();
            isBlacklisted[accounts[i]] = blacklisted;
            if (blacklisted) _blacklist.add(accounts[i]);
            else _blacklist.remove(accounts[i]);
            emit BlacklistUpdated(accounts[i], blacklisted);
        }
    }

    /// @notice Replace the whole price-signer set. `threshold` must be a strict majority, so two
    ///         disjoint groups of signers can never both reach it.
    function setPriceSigners(address[] calldata signers, uint8 threshold) external onlyRole(DEFAULT_ADMIN_ROLE) {
        uint256 n = signers.length;
        if (n == 0 || n > MAX_PRICE_SIGNERS || threshold == 0 || threshold > n || uint256(threshold) * 2 <= n) {
            revert InvalidSignerSet(n, threshold);
        }
        uint256 oldCount = _priceSigners.length;
        for (uint256 i; i < oldCount; ++i) {
            isPriceSigner[_priceSigners[i]] = false;
        }
        address[] memory old = _priceSigners;
        delete _priceSigners;
        for (uint256 i; i < n; ++i) {
            address s = signers[i];
            if (s == address(0)) revert ZeroAddress();
            if (isPriceSigner[s]) revert DuplicateAddress(s);
            isPriceSigner[s] = true;
            _priceSigners.push(s);
        }
        for (uint256 i; i < old.length; ++i) {
            if (!isPriceSigner[old[i]]) emit PriceSignerUpdated(old[i], false);
        }
        for (uint256 i; i < n; ++i) {
            emit PriceSignerUpdated(signers[i], true);
        }
        oracle.threshold = threshold;
        emit PriceSignersSet(signers, threshold);
    }

    /// @notice Report age, signer agreement and allowed clock skew for price reports.
    function setOracleParams(uint32 maxReportAge, uint16 maxSpreadBps) external onlyRole(DEFAULT_ADMIN_ROLE) {
        _setOracleParams(maxReportAge, maxSpreadBps);
    }

    /// @notice Maximum age of price reports used for liquidations (5–60 s, default 15 s).
    function setLiquidationReportAge(uint32 maxAge) external onlyRole(DEFAULT_ADMIN_ROLE) {
        _setLiquidationReportAge(maxAge);
    }

    function pause() external onlyRole(GUARDIAN_ROLE) {
        _pause();
    }

    function unpause() external onlyRole(DEFAULT_ADMIN_ROLE) {
        _unpause();
    }

    // ───────────────────────────── Internal ──────────────────────────

    function _hashOpen(OpenQuote calldata q) internal view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(
                abi.encode(
                    OPEN_QUOTE_TYPEHASH, q.trader, q.assetId, q.acfIn, q.leverage, q.usdPrice, q.nonce, q.deadline
                )
            )
        );
    }

    function _hashClose(CloseQuote calldata q) internal view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(abi.encode(CLOSE_QUOTE_TYPEHASH, q.trader, q.tradeId, q.usdPrice, q.nonce, q.deadline))
        );
    }

    /// @dev The quote must be signed by one of the two current quote keys.
    function _verifyQuote(bytes32 digest, bytes calldata quoteSig) internal view {
        (address signer, ECDSA.RecoverError err,) = ECDSA.tryRecover(digest, quoteSig);
        if (err != ECDSA.RecoverError.NoError) revert InvalidQuoteSignature();
        if (!isQuoteSigner(signer)) revert InvalidQuoteSigner(signer);
    }

    /// @dev The quoted price must be exactly the median of valid price reports.
    function _quotedPrice(bytes32 assetId, uint256 quoted, SignedPrice[] calldata prices)
        internal
        view
        returns (uint256 usdPrice)
    {
        usdPrice = verifyPrices(assetId, prices);
        if (usdPrice != quoted) revert QuotePriceMismatch(quoted, usdPrice);
    }

    function _useNonce(address trader, uint256 nonce) internal {
        if (nonceUsed[trader][nonce]) revert NonceAlreadyUsed(trader, nonce);
        nonceUsed[trader][nonce] = true;
    }

    /// @notice The payout formula, in USD then converted to ACF:
    ///         equityUsd = units x exitUsd - marginUsd x (lev - 1), never below 0 (a loss never
    ///         exceeds the stake); gross ACF = equityUsd / acfUsd; the close fee is taken from it.
    ///         No payout cap. Public so the Lens and backend use exactly this maths.
    function computePayout(
        uint256 units,
        uint256 exitUsd,
        uint256 marginUsd,
        uint256 lev,
        uint256 acfUsd,
        uint256 closeFeeBps
    ) public pure returns (uint256 net, uint256 fee) {
        uint256 valueUsd = units * exitUsd / 1e18;
        uint256 borrowedUsd = marginUsd * (lev - 1);
        uint256 equityUsd = valueUsd > borrowedUsd ? valueUsd - borrowedUsd : 0;
        uint256 gross = equityUsd * 1e18 / acfUsd;
        fee = gross * closeFeeBps / BPS;
        net = gross - fee;
    }

    function _setParams(Params memory p) internal {
        if (p.openFeeBps > MAX_FEE_BPS) revert FeeTooHigh(p.openFeeBps, MAX_FEE_BPS);
        if (p.closeFeeBps > MAX_FEE_BPS) revert FeeTooHigh(p.closeFeeBps, MAX_FEE_BPS);
        if (p.minHoldTime > MAX_HOLD_TIME) revert HoldTimeTooLong(p.minHoldTime, MAX_HOLD_TIME);
        params = p;
        emit ParamsSet(p);
    }

    function _setLeverageParams(LeverageParams memory lp) internal {
        if (lp.lowLeverage > MAX_LEVERAGE) revert LeverageTooHigh(lp.lowLeverage, MAX_LEVERAGE);
        if (lp.highLeverage > MAX_LEVERAGE) revert LeverageTooHigh(lp.highLeverage, MAX_LEVERAGE);
        if (lp.liquidationLossBps == 0 || lp.liquidationLossBps >= BPS) {
            revert InvalidLiquidationLoss(lp.liquidationLossBps);
        }
        leverageParams = lp;
        emit LeverageParamsSet(lp);
    }

    function _setOracleParams(uint32 maxReportAge, uint16 maxSpreadBps) internal {
        if (maxReportAge < MIN_REPORT_AGE || maxReportAge > MAX_REPORT_AGE) {
            revert ReportAgeOutOfRange(maxReportAge, MIN_REPORT_AGE, MAX_REPORT_AGE);
        }
        if (maxSpreadBps == 0 || maxSpreadBps > MAX_SPREAD_BPS) revert SpreadOutOfRange(maxSpreadBps, MAX_SPREAD_BPS);
        oracle.maxReportAge = maxReportAge;
        oracle.maxSpreadBps = maxSpreadBps;
        emit OracleParamsSet(maxReportAge, maxSpreadBps);
    }

    function _setLiquidationReportAge(uint32 maxAge) internal {
        if (maxAge < MIN_LIQUIDATION_REPORT_AGE || maxAge > MAX_LIQUIDATION_REPORT_AGE) {
            revert ReportAgeOutOfRange(maxAge, MIN_LIQUIDATION_REPORT_AGE, MAX_LIQUIDATION_REPORT_AGE);
        }
        oracle.maxLiquidationReportAge = maxAge;
        emit LiquidationReportAgeSet(maxAge);
    }

    function _setAcfPriceSource(address source, bytes4 selector, uint8 decimals) internal {
        if (source.code.length == 0) revert NotAContract(source);
        if (decimals > 36) revert DecimalsTooLarge(decimals);
        acfPriceSource = AcfPriceSource(source, selector, decimals);
        acfUsdPrice(); // must answer, within bounds, right now
        emit AcfPriceSourceSet(source, selector, decimals);
    }

    function _setAcfPriceBounds(uint256 minPrice, uint256 maxPrice) internal {
        if (minPrice == 0 || maxPrice <= minPrice) revert InvalidAcfPriceBounds(minPrice, maxPrice);
        minAcfUsdPrice = minPrice;
        maxAcfUsdPrice = maxPrice;
        emit AcfPriceBoundsSet(minPrice, maxPrice);
    }

    function _setQuoteSigner(uint8 slot, address newSigner) internal {
        if (slot > 1) revert InvalidSlot(slot);
        address other = slot == 0 ? _quoteSigner1 : _quoteSigner0;
        if (newSigner == address(0)) revert ZeroAddress();
        if (newSigner == other) revert DuplicateAddress(newSigner);
        address old;
        if (slot == 0) {
            old = _quoteSigner0;
            _quoteSigner0 = newSigner;
        } else {
            old = _quoteSigner1;
            _quoteSigner1 = newSigner;
        }
        emit QuoteSignerUpdated(slot, old, newSigner);
    }

    function _setLiquidator(uint8 slot, address newLiquidator) internal {
        if (slot > 1) revert InvalidSlot(slot);
        address other = slot == 0 ? _liquidator1 : _liquidator0;
        if (newLiquidator == address(0)) revert ZeroAddress();
        if (newLiquidator == other) revert DuplicateAddress(newLiquidator);
        address old;
        if (slot == 0) {
            old = _liquidator0;
            _liquidator0 = newLiquidator;
        } else {
            old = _liquidator1;
            _liquidator1 = newLiquidator;
        }
        emit LiquidatorUpdated(slot, old, newLiquidator);
    }

    function _notBlacklisted(address account) internal view {
        if (isBlacklisted[account]) revert AccountBlacklisted(account);
    }
}
