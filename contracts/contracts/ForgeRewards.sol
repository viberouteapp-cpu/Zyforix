// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @title ForgeRewards v2 — pays out $FORGE earned in Zyforix.
/// @notice The backend signs an EIP-712 `Claim` voucher after debiting the
///         player's off-chain balance. The player submits it here and the
///         contract pays from its own pre-funded $FORGE pool.
///
/// What the signature binds (all of it, so nothing can be replayed or reused):
///   - recipient (`to`)        – only that wallet can receive the payout
///   - amount
///   - claimId                 – unique per voucher, can be used exactly once
///   - deadline                – voucher expires; backend refunds unused ones
///   - chainId + this contract – via the EIP-712 domain separator
contract ForgeRewards is EIP712, Ownable2Step, Pausable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    bytes32 public constant CLAIM_TYPEHASH =
        keccak256("Claim(address to,uint256 amount,uint256 claimId,uint256 deadline)");

    IERC20 public immutable token;
    address public signer;

    /// @notice Largest single payout allowed (defence in depth if the signer leaks).
    uint256 public maxClaimAmount;
    /// @notice Total that can be paid out per UTC day across all players. 0 = unlimited.
    uint256 public dailyCap;

    mapping(uint256 => bool) public claimed;              // claimId => used
    mapping(uint256 => uint256) public paidOnDay;         // day index => total paid

    event Claimed(address indexed to, uint256 indexed claimId, uint256 amount);
    event SignerUpdated(address indexed oldSigner, address indexed newSigner);
    event LimitsUpdated(uint256 maxClaimAmount, uint256 dailyCap);

    error InvalidSignature();
    error Expired();
    error AlreadyClaimed();
    error AmountTooLarge();
    error DailyCapReached();
    error ZeroAddress();

    constructor(
        IERC20 token_,
        address signer_,
        address owner_,
        uint256 maxClaimAmount_,
        uint256 dailyCap_
    ) EIP712("ForgeRewards", "2") Ownable(owner_) {
        if (address(token_) == address(0) || signer_ == address(0)) revert ZeroAddress();
        token = token_;
        signer = signer_;
        maxClaimAmount = maxClaimAmount_;
        dailyCap = dailyCap_;
        emit SignerUpdated(address(0), signer_);
        emit LimitsUpdated(maxClaimAmount_, dailyCap_);
    }

    // ───────────────────────────── player ─────────────────────────────

    function claim(uint256 amount, uint256 claimId, uint256 deadline, bytes calldata signature)
        external
        nonReentrant
        whenNotPaused
    {
        if (block.timestamp > deadline) revert Expired();
        if (claimed[claimId]) revert AlreadyClaimed();
        if (amount == 0 || amount > maxClaimAmount) revert AmountTooLarge();

        bytes32 digest = _hashTypedDataV4(
            keccak256(abi.encode(CLAIM_TYPEHASH, msg.sender, amount, claimId, deadline))
        );
        // OZ ECDSA rejects malleable (high-s) signatures.
        (address recovered, ECDSA.RecoverError err,) = ECDSA.tryRecover(digest, signature);
        if (err != ECDSA.RecoverError.NoError || recovered != signer) revert InvalidSignature();

        if (dailyCap != 0) {
            uint256 day = block.timestamp / 1 days;
            uint256 newTotal = paidOnDay[day] + amount;
            if (newTotal > dailyCap) revert DailyCapReached();
            paidOnDay[day] = newTotal;
        }

        claimed[claimId] = true;
        token.safeTransfer(msg.sender, amount);
        emit Claimed(msg.sender, claimId, amount);
    }

    /// @notice Lets the frontend/backend compute the exact digest for debugging.
    function hashClaim(address to, uint256 amount, uint256 claimId, uint256 deadline)
        external
        view
        returns (bytes32)
    {
        return _hashTypedDataV4(keccak256(abi.encode(CLAIM_TYPEHASH, to, amount, claimId, deadline)));
    }

    function poolBalance() external view returns (uint256) {
        return token.balanceOf(address(this));
    }

    // ───────────────────────────── owner ──────────────────────────────

    function setSigner(address newSigner) external onlyOwner {
        if (newSigner == address(0)) revert ZeroAddress();
        emit SignerUpdated(signer, newSigner);
        signer = newSigner;
    }

    function setLimits(uint256 maxClaimAmount_, uint256 dailyCap_) external onlyOwner {
        maxClaimAmount = maxClaimAmount_;
        dailyCap = dailyCap_;
        emit LimitsUpdated(maxClaimAmount_, dailyCap_);
    }

    function pause() external onlyOwner { _pause(); }
    function unpause() external onlyOwner { _unpause(); }

    /// @notice Recover tokens from the pool (e.g. when migrating to a new contract).
    function sweep(IERC20 anyToken, address to, uint256 amount) external onlyOwner {
        if (to == address(0)) revert ZeroAddress();
        anyToken.safeTransfer(to, amount);
    }
}
