// SPDX-License-Identifier: MIT
pragma solidity ^0.8.35;

import {Script} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {AgentMandate} from "../src/rams/AgentMandate.sol";
import {AgentExecutor} from "../src/rams/AgentExecutor.sol";
import {ComplianceProvider} from "../src/rams/ComplianceProvider.sol";
import {IAgentMandate} from "../src/rams/interfaces/IAgentMandate.sol";
import {KaiToken} from "./fixtures/KaiToken.sol";

/// @notice Replays explicit transfer intents in Forge's local EVM without broadcasting.
contract ReplayTransfers is Script {
    struct Limits {
        uint48 validForSeconds;
        uint256 maxPerTransaction;
        uint256 maxCumulative;
        uint256 capacity;
        uint256 available;
        uint256 refillAmount;
        uint48 refillPeriod;
    }

    struct Step {
        uint48 afterSeconds;
        address recipient;
        uint256 amount;
    }

    struct Input {
        address allowedRecipient;
        uint256 initialBalance;
        Limits limits;
        Step[] steps;
    }

    struct Result {
        uint8 reason;
        uint256 available;
        uint256 cumulativeUsed;
        uint256 balance;
    }

    bytes4 private constant TRANSFER = IERC20.transfer.selector;
    bytes32 private constant IDENTITY = keccak256("kai-local-preview");
    address private constant AGENT = address(0xCA1);
    address private constant ADMIN = address(0xCA2);

    function run(bytes calldata encoded) external returns (bytes memory) {
        Input memory input = abi.decode(encoded, (Input));
        AgentMandate mandate = new AgentMandate(ADMIN);
        ComplianceProvider compliance = new ComplianceProvider(ADMIN);
        KaiToken token = new KaiToken("Kai Preview Token", "kPREVIEW", 6, ADMIN);
        uint256 principalKey = uint256(keccak256("kai-local-preview-principal"));
        address principal = vm.addr(principalKey);
        require(input.allowedRecipient != principal, "Preview recipient cannot be the principal");
        vm.startPrank(ADMIN);
        compliance.grantPrincipal(principal, IDENTITY, 0);
        token.mint(principal, input.initialBalance);
        vm.stopPrank();
        vm.signAndAttachDelegation(address(new AgentExecutor(mandate)), principalKey);

        uint48 start = uint48(vm.getBlockTimestamp());
        _grant(mandate, compliance, token, principal, start, input);
        Result[] memory results = new Result[](input.steps.length);
        for (uint256 i = 0; i < input.steps.length; i++) {
            Step memory step = input.steps[i];
            require(step.recipient != principal, "Preview recipient cannot be the principal");
            vm.warp(start + step.afterSeconds);
            results[i] = _replayStep(mandate, token, principal, step);
        }
        return abi.encode(results);
    }

    function _grant(
        AgentMandate mandate,
        ComplianceProvider compliance,
        KaiToken token,
        address principal,
        uint48 start,
        Input memory input
    ) private {
        IAgentMandate.Action[] memory actions = new IAgentMandate.Action[](1);
        actions[0].action = bytes32(TRANSFER);
        actions[0].constraints = new IAgentMandate.Constraint[](1);
        actions[0].constraints[0] =
            IAgentMandate.Constraint(0, IAgentMandate.Check.EQUALS, bytes32(uint256(uint160(input.allowedRecipient))));
        Limits memory candidate = input.limits;
        IAgentMandate.Limit[] memory limits = new IAgentMandate.Limit[](1);
        limits[0] = IAgentMandate.Limit(
            address(token),
            IAgentMandate.Direction.OUTFLOW,
            candidate.refillPeriod,
            candidate.maxPerTransaction,
            candidate.capacity,
            candidate.refillAmount,
            candidate.available,
            candidate.maxCumulative,
            0
        );
        vm.prank(principal);
        mandate.grantMandate(
            IAgentMandate.GrantMandateParams({
                agent: AGENT,
                validFrom: start,
                validUntil: start + candidate.validForSeconds,
                principal: principal,
                complianceProvider: address(compliance),
                identityRef: IDENTITY,
                target: address(token),
                actions: actions,
                limits: limits,
                metadata: bytes32(0),
                deadline: 0
            }),
            ""
        );
    }

    function _replayStep(AgentMandate mandate, KaiToken token, address principal, Step memory step)
        private
        returns (Result memory)
    {
        bytes memory data = abi.encodeCall(IERC20.transfer, (step.recipient, step.amount));
        IAgentMandate.Flow[] memory flows = new IAgentMandate.Flow[](1);
        flows[0] = IAgentMandate.Flow(address(token), IAgentMandate.Direction.OUTFLOW, step.amount);
        (, IAgentMandate.MandateReason reason) =
            mandate.canExecute(AGENT, principal, address(token), bytes32(TRANSFER), data, flows);

        uint8 code = uint8(reason);
        if (reason == IAgentMandate.MandateReason.OK) {
            if (token.balanceOf(principal) < step.amount) {
                code = type(uint8).max;
            } else {
                vm.prank(AGENT);
                AgentExecutor(payable(principal)).execute(address(token), data);
            }
        }
        IAgentMandate.Limit memory limit = mandate.getLimits(AGENT, principal, address(token))[0];
        return Result(code, limit.available, limit.cumulativeUsed, token.balanceOf(principal));
    }
}
