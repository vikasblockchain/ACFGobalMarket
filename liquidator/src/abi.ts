import { parseAbi } from 'viem';

/** The parts of TradingEngine the bot uses. Must match the contract. */
const TRADE =
  'struct Trade { address owner; uint8 status; uint8 leverage; uint64 openedAt; uint64 closedAt; bytes32 assetId; uint128 acfIn; uint128 margin; uint128 marginUsd; uint128 units; uint128 entryUsd; uint128 liquidationUsd; uint128 exitUsd; uint128 payout; }';

export const engineAbi = parseAbi([
  TRADE,
  'struct SignedPrice { uint256 usdPrice; uint256 observedAt; bytes signature; }',
  'function liquidate(bytes32 assetId, uint256[] tradeIds, SignedPrice[] prices) returns (uint256 liquidated)',
  'function nextTradeId() view returns (uint256)',
  'function paused() view returns (bool)',
  'function isLiquidator(address account) view returns (bool)',
  'function oracle() view returns (uint8 threshold, uint32 maxReportAge, uint16 maxSpreadBps, uint32 maxLiquidationReportAge)',
  'function getPriceSigners() view returns (address[])',
  'function getTrades(uint256 fromId, uint256 count) view returns (Trade[] trades)',
  'event TradeLiquidated(uint256 indexed tradeId, address indexed owner, bytes32 indexed assetId, uint256 acfIn, uint256 exitUsd, uint256 acfUsdPrice, address liquidator)',
  // errors, so reverts are logged by name
  'error NotLiquidator(address caller)',
  'error ZeroPrice()',
  'error NotEnoughPriceReports(uint256 given, uint256 required)',
  'error InvalidPriceReportSignature(uint256 index)',
  'error UnknownPriceSigner(address signer)',
  'error PriceSignersNotSorted(uint256 index)',
  'error PriceReportStale(uint256 observedAt, uint256 maxAge)',
  'error PriceReportFromFuture(uint256 observedAt)',
  'error PriceReportsDisagree(uint256 lowest, uint256 highest)',
  'error EnforcedPause()',
]);


/** TradingEngine.Status */
export const STATUS_OPEN = 1;
