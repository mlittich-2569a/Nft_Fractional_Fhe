pragma solidity ^0.8.24;

import { FHE, euint32, ebool } from "@fhevm/solidity/lib/FHE.sol";
import { SepoliaConfig } from "@fhevm/solidity/config/ZamaConfig.sol";

contract NftFractionalFhe is SepoliaConfig {
    using FHE for euint32;
    using FHE for ebool;

    error NotOwner();
    error NotProvider();
    error Paused();
    error CooldownActive();
    error BatchClosed();
    error BatchOpen();
    error InvalidArgument();
    error ReplayDetected();
    error StateMismatch();
    error DecryptionFailed();
    error NotInitialized();

    address public owner;
    mapping(address => bool) public isProvider;
    bool public paused;
    uint256 public cooldownSeconds;
    mapping(address => uint256) public lastSubmissionTime;
    mapping(address => uint256) public lastDecryptionRequestTime;

    uint256 public currentBatchId;
    mapping(uint256 => bool) public isBatchClosed;

    struct ShareholderInfo {
        euint32 encryptedShares;
        ebool encryptedIsActive;
    }
    mapping(uint256 => mapping(address => ShareholderInfo)) public batchShareholders;

    struct DecryptionContext {
        uint256 batchId;
        bytes32 stateHash;
        bool processed;
    }
    mapping(uint256 => DecryptionContext) public decryptionContexts;

    event OwnershipTransferred(address indexed oldOwner, address indexed newOwner);
    event ProviderAdded(address indexed provider);
    event ProviderRemoved(address indexed provider);
    event PausedSet(bool paused);
    event CooldownSecondsSet(uint256 oldCooldown, uint256 newCooldown);
    event BatchOpened(uint256 batchId);
    event BatchClosed(uint256 batchId);
    event ShareholderInfoSubmitted(uint256 indexed batchId, address indexed shareholder);
    event DecryptionRequested(uint256 indexed requestId, uint256 batchId);
    event DecryptionCompleted(uint256 indexed requestId, uint256 batchId, uint256 totalActiveShares);

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier onlyProvider() {
        if (!isProvider[msg.sender]) revert NotProvider();
        _;
    }

    modifier whenNotPaused() {
        if (paused) revert Paused();
        _;
    }

    constructor() {
        owner = msg.sender;
        isProvider[owner] = true;
        currentBatchId = 1; // Start with batch 1
        cooldownSeconds = 60; // Default cooldown
        FHE.init();
    }

    function transferOwnership(address newOwner) external onlyOwner {
        if (newOwner == address(0)) revert InvalidArgument();
        address oldOwner = owner;
        owner = newOwner;
        // New owner might not be a provider, so add them
        if (!isProvider[newOwner]) {
            isProvider[newOwner] = true;
            emit ProviderAdded(newOwner);
        }
        emit OwnershipTransferred(oldOwner, newOwner);
    }

    function addProvider(address provider) external onlyOwner {
        if (provider == address(0)) revert InvalidArgument();
        if (!isProvider[provider]) {
            isProvider[provider] = true;
            emit ProviderAdded(provider);
        }
    }

    function removeProvider(address provider) external onlyOwner {
        if (provider == owner) revert InvalidArgument(); // Owner cannot remove themselves as provider
        if (isProvider[provider]) {
            isProvider[provider] = false;
            emit ProviderRemoved(provider);
        }
    }

    function setPaused(bool _paused) external onlyOwner {
        paused = _paused;
        emit PausedSet(_paused);
    }

    function setCooldownSeconds(uint256 _cooldownSeconds) external onlyOwner {
        uint256 oldCooldown = cooldownSeconds;
        cooldownSeconds = _cooldownSeconds;
        emit CooldownSecondsSet(oldCooldown, _cooldownSeconds);
    }

    function openNewBatch() external onlyOwner whenNotPaused {
        if (!isBatchClosed[currentBatchId]) revert BatchOpen();
        currentBatchId++;
        // New batch is open by default
        emit BatchOpened(currentBatchId);
    }

    function closeBatch(uint256 batchId) external onlyOwner whenNotPaused {
        if (batchId == 0 || batchId > currentBatchId) revert InvalidArgument();
        if (isBatchClosed[batchId]) revert BatchClosed();
        isBatchClosed[batchId] = true;
        emit BatchClosed(batchId);
    }

    function submitShareholderInfo(
        uint256 batchId,
        euint32 encryptedShares,
        ebool encryptedIsActive
    ) external onlyProvider whenNotPaused {
        if (batchId == 0 || batchId > currentBatchId) revert InvalidArgument();
        if (isBatchClosed[batchId]) revert BatchClosed();
        if (block.timestamp < lastSubmissionTime[msg.sender] + cooldownSeconds) {
            revert CooldownActive();
        }

        _initIfNeeded(encryptedShares);
        _initIfNeeded(encryptedIsActive);

        batchShareholders[batchId][msg.sender] = ShareholderInfo(encryptedShares, encryptedIsActive);
        lastSubmissionTime[msg.sender] = block.timestamp;
        emit ShareholderInfoSubmitted(batchId, msg.sender);
    }

    function requestTotalActiveShares(uint256 batchId) external whenNotPaused {
        if (batchId == 0 || batchId > currentBatchId) revert InvalidArgument();
        if (!isBatchClosed[batchId]) revert BatchOpen(); // Only allow for closed batches

        if (block.timestamp < lastDecryptionRequestTime[msg.sender] + cooldownSeconds) {
            revert CooldownActive();
        }
        lastDecryptionRequestTime[msg.sender] = block.timestamp;

        euint32 totalActiveShares = FHE.asEuint32(0);
        bool initialized = false;

        address[] memory shareholders = new address[](1); // Simplified: only owner for demo
        shareholders[0] = owner;

        for (uint256 i = 0; i < shareholders.length; i++) {
            ShareholderInfo storage info = batchShareholders[batchId][shareholders[i]];
            _requireInitialized(info.encryptedShares);
            _requireInitialized(info.encryptedIsActive);

            euint32 sharesToAdd = info.encryptedShares;
            // If active, add shares, else add 0 (effectively skip)
            sharesToAdd = info.encryptedIsActive.select(sharesToAdd, FHE.asEuint32(0));

            if (initialized) {
                totalActiveShares = totalActiveShares.add(sharesToAdd);
            } else {
                totalActiveShares = sharesToAdd;
                initialized = true;
            }
        }

        // If no shareholders or no active ones, totalActiveShares might be uninitialized.
        // FHE.requestDecryption needs initialized ciphertexts.
        if (!initialized) {
            totalActiveShares = FHE.asEuint32(0); // Default to 0 if no active shares
        }
        _requireInitialized(totalActiveShares);

        bytes32[] memory cts = new bytes32[](1);
        cts[0] = FHE.toBytes32(totalActiveShares);

        bytes32 stateHash = _hashCiphertexts(cts);

        uint256 requestId = FHE.requestDecryption(cts, this.myCallback.selector);
        decryptionContexts[requestId] = DecryptionContext(batchId, stateHash, false);
        emit DecryptionRequested(requestId, batchId);
    }

    function myCallback(
        uint256 requestId,
        bytes memory cleartexts,
        bytes memory proof
    ) public {
        if (decryptionContexts[requestId].processed) revert ReplayDetected();

        // Rebuild cts array in the exact same order as in requestTotalActiveShares
        euint32 totalActiveShares = FHE.asEuint32(0);
        bool initialized = false;
        address[] memory shareholders = new address[](1); // Must match requestTotalActiveShares
        shareholders[0] = owner;

        for (uint256 i = 0; i < shareholders.length; i++) {
            ShareholderInfo storage info = batchShareholders[decryptionContexts[requestId].batchId][shareholders[i]];
            _requireInitialized(info.encryptedShares);
            _requireInitialized(info.encryptedIsActive);

            euint32 sharesToAdd = info.encryptedShares;
            sharesToAdd = info.encryptedIsActive.select(sharesToAdd, FHE.asEuint32(0));

            if (initialized) {
                totalActiveShares = totalActiveShares.add(sharesToAdd);
            } else {
                totalActiveShares = sharesToAdd;
                initialized = true;
            }
        }
        if (!initialized) {
             totalActiveShares = FHE.asEuint32(0);
        }
        _requireInitialized(totalActiveShares);

        bytes32[] memory cts = new bytes32[](1);
        cts[0] = FHE.toBytes32(totalActiveShares);

        bytes32 currentHash = _hashCiphertexts(cts);
        if (currentHash != decryptionContexts[requestId].stateHash) {
            revert StateMismatch();
        }

        if (!FHE.checkSignatures(requestId, cleartexts, proof)) {
            revert DecryptionFailed();
        }

        uint256 decryptedTotalActiveShares = abi.decode(cleartexts, (uint256));
        decryptionContexts[requestId].processed = true;
        emit DecryptionCompleted(requestId, decryptionContexts[requestId].batchId, decryptedTotalActiveShares);
    }

    function _hashCiphertexts(bytes32[] memory cts) internal pure returns (bytes32) {
        return keccak256(abi.encode(cts, address(this)));
    }

    function _initIfNeeded(euint32 ct) internal {
        if (!FHE.isInitialized(ct)) FHE.init();
    }

    function _initIfNeeded(ebool ct) internal {
        if (!FHE.isInitialized(ct)) FHE.init();
    }

    function _requireInitialized(euint32 ct) internal pure {
        if (!FHE.isInitialized(ct)) revert NotInitialized();
    }

    function _requireInitialized(ebool ct) internal pure {
        if (!FHE.isInitialized(ct)) revert NotInitialized();
    }
}