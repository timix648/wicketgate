// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.24;

interface IPreconfSigners {
    function signers(address) external view returns (uint256 bond, uint256 locked, uint64 unbondAt);
}

/// @title SignerBoard
/// @notice Where PreconfPool's pre-confirmers say how to reach them. Anyone with a bond in the pool can
/// publish one https endpoint; operators read the list and ask any two bonded signers to vouch for a
/// withdrawal. A listing grants nothing: the pool still checks each signer's ML-DSA-87 signature and
/// bond on every payout, so a dishonest listing can only fail to answer.
contract SignerBoard {
    IPreconfSigners public immutable pool;
    uint256 public constant MAX_ENDPOINT = 200;

    mapping(address => string) public endpointOf;
    address[] private _listed;
    mapping(address => bool) public isListed;

    event Announced(address indexed signer, string endpoint);
    event Withdrawn(address indexed signer);

    error NotBonded();
    error BadEndpoint();

    constructor(IPreconfSigners pool_) {
        pool = pool_;
    }

    /// @notice Publish (or replace) the caller's endpoint. The caller must hold a bond in the pool.
    function announce(string calldata endpoint) external {
        (uint256 bond,,) = pool.signers(msg.sender);
        if (bond == 0) revert NotBonded();
        bytes calldata b = bytes(endpoint);
        if (b.length < 12 || b.length > MAX_ENDPOINT) revert BadEndpoint();
        // https:// only, and no spaces or quotes that could break a client
        if (!(b[0] == "h" && b[1] == "t" && b[2] == "t" && b[3] == "p" && b[4] == "s" && b[5] == ":" && b[6] == "/" && b[7] == "/")) {
            revert BadEndpoint();
        }
        for (uint256 i = 8; i < b.length; i++) {
            bytes1 c = b[i];
            if (c <= 0x20 || c == '"' || c == "'" || c == "<" || c == ">" || c == "\\" || c >= 0x7f) revert BadEndpoint();
        }
        endpointOf[msg.sender] = endpoint;
        if (!isListed[msg.sender]) {
            isListed[msg.sender] = true;
            _listed.push(msg.sender);
        }
        emit Announced(msg.sender, endpoint);
    }

    /// @notice Stop being listed.
    function withdraw() external {
        delete endpointOf[msg.sender];
        emit Withdrawn(msg.sender);
    }

    /// @notice Every signer that ever announced, with its current endpoint (empty if withdrawn) and bond.
    function list() external view returns (address[] memory who, string[] memory endpoint, uint256[] memory bond) {
        uint256 n = _listed.length;
        who = new address[](n);
        endpoint = new string[](n);
        bond = new uint256[](n);
        for (uint256 i; i < n; i++) {
            address s = _listed[i];
            who[i] = s;
            endpoint[i] = endpointOf[s];
            (bond[i],,) = pool.signers(s);
        }
    }
}
