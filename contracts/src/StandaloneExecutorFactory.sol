// SPDX-License-Identifier: MIT
pragma solidity ^0.8.35;

import {StandaloneExecutor} from "./StandaloneExecutor.sol";
import {AgentMandate} from "./rams/AgentMandate.sol";
import {Create2} from "@openzeppelin/contracts/utils/Create2.sol";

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

    /// @notice The address of the principal's executor, deployed or not.
    function executorOf(address principal) external view returns (address) {
        return Create2.computeAddress(
            bytes32(uint256(uint160(principal))),
            keccak256(abi.encodePacked(type(StandaloneExecutor).creationCode, abi.encode(rams, principal)))
        );
    }
}
