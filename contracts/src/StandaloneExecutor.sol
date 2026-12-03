// SPDX-License-Identifier: MIT
pragma solidity ^0.8.35;

import {IAgentExecutor} from "./rams/interfaces/IAgentExecutor.sol";
import {IAgentMandate} from "./rams/interfaces/IAgentMandate.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @notice ERC-8226 standalone executor for one principal, for chains without EIP-7702 such as Hedera. The principal
///         keeps its assets and gives this contract an allowance. The agent calls execute: the executor checks the
///         mandate, makes the call, and records the change of the principal's balances as flows. It holds no assets.
/// @dev Needs RECORDER_ROLE on the registry, because the registry sees this contract, not the principal, as caller.
contract StandaloneExecutor is IAgentExecutor, ReentrancyGuard {
    IAgentMandate public immutable rams;
    address public immutable principal;

    error InvalidData();
    error CannotExecute(address agent, address target, bytes4 selector, IAgentMandate.MandateReason reason);
    error CallFailed(bytes returnData);

    constructor(IAgentMandate ramsRegistry, address principalAccount) {
        rams = ramsRegistry;
        principal = principalAccount;
    }

    /// @inheritdoc IAgentExecutor
    function execute(address target, bytes calldata data) external nonReentrant returns (bytes memory returnData) {
        if (data.length < 4) revert InvalidData();

        address agent = msg.sender;
        bytes32 action = bytes32(bytes4(data[:4]));
        {
            (bool allowed, IAgentMandate.MandateReason reason) =
                rams.canExecute(agent, principal, target, action, data, new IAgentMandate.Flow[](0));
            if (!allowed) revert CannotExecute(agent, target, bytes4(action), reason);
        }

        IAgentMandate.Limit[] memory limits = rams.getLimits(agent, principal, target);
        uint256[] memory held = new uint256[](limits.length);
        for (uint256 index = 0; index < limits.length; index++) {
            held[index] = IERC20(limits[index].asset).balanceOf(principal);
        }

        bool ok;
        (ok, returnData) = target.call(data);
        if (!ok) revert CallFailed(returnData);

        IAgentMandate.Flow[] memory flows = new IAgentMandate.Flow[](limits.length);
        for (uint256 index = 0; index < limits.length; index++) {
            uint256 remaining = IERC20(limits[index].asset).balanceOf(principal);
            (uint256 start, uint256 end) = limits[index].direction == IAgentMandate.Direction.OUTFLOW
                ? (held[index], remaining)
                : (remaining, held[index]);
            flows[index] =
                IAgentMandate.Flow(limits[index].asset, limits[index].direction, start > end ? start - end : 0);
        }
        rams.recordExecution(agent, principal, target, action, data, flows);
    }
}
