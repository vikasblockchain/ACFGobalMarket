// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {AccessControlEnumerable} from "@openzeppelin/contracts/access/extensions/AccessControlEnumerable.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// @title Treasury
/// @notice Holds the house's ACF. Trade stakes are paid in here; sell payouts are paid out of here.
///         Only the admin can add or withdraw funds. Nothing is locked for open trades: if the
///         balance is too low when a trade closes, the sell reverts until the admin tops it up.
contract Treasury is AccessControlEnumerable {
    using SafeERC20 for IERC20;

    /// @notice The TradingEngine. The only address that can make the Treasury pay.
    bytes32 public constant ENGINE_ROLE = keccak256("ENGINE_ROLE");

    IERC20 public immutable acf;

    /// @notice Running totals for the admin dashboard (18-decimal ACF).
    uint256 public totalFunded;
    /// @notice Trade stakes received through the engine (incoming money from buys).
    uint256 public totalStakesReceived;
    uint256 public totalWithdrawn;
    uint256 public totalPaid;

    event Funded(address indexed from, uint256 amount);
    event Withdrawn(address indexed to, uint256 amount);
    /// @notice ACF paid out for trade `tradeId` on asset `assetId` (asset ids are the code as text,
    ///         e.g. "XAU"). `kind`: 1 = sell, 2 = user's emergency refund, 3 = admin refund.
    event Paid(uint256 indexed tradeId, address indexed to, bytes32 indexed assetId, uint256 amount, uint8 kind);
    /// @notice A trade stake arrived (the engine moves it in, then reports it here).
    event StakeReceived(uint256 indexed tradeId, address indexed from, bytes32 indexed assetId, uint256 amount);

    /// @dev The Treasury holds less ACF than this payout or withdrawal needs: fund it first.
    error InsufficientTreasuryBalance(uint256 needed, uint256 available);
    /// @dev An address that must be set is the zero address.
    error ZeroAddress();
    /// @dev An amount of zero where a positive amount is required.
    error ZeroAmount();

    constructor(address admin, IERC20 acf_) {
        if (admin == address(0) || address(acf_) == address(0)) revert ZeroAddress();
        acf = acf_;
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
    }

    /// @notice ACF the Treasury holds.
    function balance() public view returns (uint256) {
        return acf.balanceOf(address(this));
    }

    // ───────────────────────────── Admin ─────────────────────────────

    /// @notice Add ACF from the admin's wallet (approve this contract first).
    function fund(uint256 amount) external onlyRole(DEFAULT_ADMIN_ROLE) {
        if (amount == 0) revert ZeroAmount();
        totalFunded += amount;
        acf.safeTransferFrom(msg.sender, address(this), amount);
        emit Funded(msg.sender, amount);
    }

    /// @notice Withdraw any amount up to the full balance. Open trades are not protected:
    ///         withdrawing too much makes their sells revert until the Treasury is funded again.
    function withdraw(address to, uint256 amount) external onlyRole(DEFAULT_ADMIN_ROLE) {
        if (to == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        uint256 bal = balance();
        if (amount > bal) revert InsufficientTreasuryBalance(amount, bal);
        totalWithdrawn += amount;
        acf.safeTransfer(to, amount);
        emit Withdrawn(to, amount);
    }

    // ───────────────────────────── Engine ────────────────────────────
    uint8 public constant PAY_SELL = 1;
    uint8 public constant PAY_REFUND = 2;
    uint8 public constant PAY_ADMIN_REFUND = 3;

    /// @notice Record a trade stake the engine has just moved into the Treasury, so every incoming
    ///         amount has a Treasury event. Bookkeeping only: it moves no tokens.
    function recordStake(uint256 tradeId, address from, bytes32 assetId, uint256 amount)
        external
        onlyRole(ENGINE_ROLE)
    {
        totalStakesReceived += amount;
        emit StakeReceived(tradeId, from, assetId, amount);
    }

    /// @notice Pay a trader for trade `tradeId`. Reverts if the balance can't cover it. A payout of 0
    ///         (a fully lost leveraged trade) moves nothing and emits nothing.
    function pay(address to, uint256 amount, uint256 tradeId, bytes32 assetId, uint8 kind)
        external
        onlyRole(ENGINE_ROLE)
    {
        if (amount == 0) return;
        uint256 bal = balance();
        if (amount > bal) revert InsufficientTreasuryBalance(amount, bal);
        totalPaid += amount;
        acf.safeTransfer(to, amount);
        emit Paid(tradeId, to, assetId, amount, kind);
    }
}
