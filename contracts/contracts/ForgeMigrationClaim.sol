// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {MerkleProof} from "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";

/// @title ForgeMigrationClaim
/// @notice Pays mainnet $FORGE allocations from the Early Player Rewards Migration snapshot.
///         One contract per final snapshot: the Merkle root is fixed at deployment and cannot be changed.
///         Leaves are keccak256(bytes.concat(keccak256(abi.encode(index, account, amount)))) — the same format
///         the Zyforix API uses (OpenZeppelin StandardMerkleTree compatible, sorted pairs).
/// @dev Intended owner: the treasury multisig. Not to be deployed until the programme's legal, supply and
///      security approvals are recorded and the contract has been independently reviewed.
contract ForgeMigrationClaim is Ownable, Pausable {
    using SafeERC20 for IERC20;

    IERC20 public immutable token;
    bytes32 public immutable merkleRoot;
    uint256 public immutable claimDeadline;

    mapping(uint256 => uint256) private claimedBitMap;

    event Claimed(uint256 indexed index, address indexed account, uint256 amount);
    event Swept(address indexed to, uint256 amount);

    error AlreadyClaimed();
    error InvalidProof();
    error ClaimWindowClosed();
    error ClaimWindowOpen();

    constructor(address token_, bytes32 merkleRoot_, uint256 claimDeadline_, address owner_) Ownable(owner_) {
        require(token_ != address(0) && merkleRoot_ != bytes32(0) && claimDeadline_ > block.timestamp, "bad params");
        token = IERC20(token_);
        merkleRoot = merkleRoot_;
        claimDeadline = claimDeadline_;
    }

    function isClaimed(uint256 index) public view returns (bool) {
        return claimedBitMap[index / 256] & (1 << (index % 256)) != 0;
    }

    /// @notice Anyone may submit a claim, but tokens always go to `account` from the snapshot.
    function claim(uint256 index, address account, uint256 amount, bytes32[] calldata proof) external whenNotPaused {
        if (block.timestamp > claimDeadline) revert ClaimWindowClosed();
        if (isClaimed(index)) revert AlreadyClaimed();
        bytes32 leaf = keccak256(bytes.concat(keccak256(abi.encode(index, account, amount))));
        if (!MerkleProof.verify(proof, merkleRoot, leaf)) revert InvalidProof();
        claimedBitMap[index / 256] |= (1 << (index % 256));
        token.safeTransfer(account, amount);
        emit Claimed(index, account, amount);
    }

    /// @notice Emergency stop if a security issue is found.
    function pause() external onlyOwner { _pause(); }
    function unpause() external onlyOwner { _unpause(); }

    /// @notice After the claim window, unclaimed tokens return to the treasury.
    function sweep(address to) external onlyOwner {
        if (block.timestamp <= claimDeadline) revert ClaimWindowOpen();
        uint256 bal = token.balanceOf(address(this));
        token.safeTransfer(to, bal);
        emit Swept(to, bal);
    }
}
