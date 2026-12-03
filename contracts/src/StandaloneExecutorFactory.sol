// SPDX-License-Identifier: MIT
pragma solidity ^0.8.35;

import {StandaloneExecutor} from "./StandaloneExecutor.sol";
import {AgentMandate} from "./rams/AgentMandate.sol";

/// @notice Deploys one StandaloneExecutor per principal at a CREATE2 address salted by the principal, and grants it
///         RECORDER_ROLE, so only executors with this code can record.
/// @dev Needs DEFAULT_ADMIN_ROLE on the registry.
contract StandaloneExecutorFactory {
    AgentMandate public immutable rams;

    constructor(AgentMandate ramsRegistry) {
        rams = ramsRegistry;
    }

    function create(address principal) external returns (StandaloneExecutor executor) {
        executor = new StandaloneExecutor{salt: bytes32(uint256(uint160(principal)))}(rams, principal);
        rams.grantRole(rams.RECORDER_ROLE(), address(executor));
    }
}
