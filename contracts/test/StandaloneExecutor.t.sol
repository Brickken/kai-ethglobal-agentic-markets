// SPDX-License-Identifier: MIT
pragma solidity ^0.8.35;

import {Test} from "forge-std/Test.sol";
import {ERC20Mock} from "@openzeppelin/contracts/mocks/token/ERC20Mock.sol";
import {StandaloneExecutor} from "../src/StandaloneExecutor.sol";
import {StandaloneExecutorFactory} from "../src/StandaloneExecutorFactory.sol";
import {AgentMandate} from "../src/rams/AgentMandate.sol";
import {ComplianceProvider} from "../src/rams/ComplianceProvider.sol";
import {IAgentMandate} from "../src/rams/interfaces/IAgentMandate.sol";

contract StandaloneExecutorTest is Test {
    AgentMandate agentMandate;
    StandaloneExecutorFactory factory;
    ERC20Mock token;
    StandaloneExecutor executor;
    address principal = makeAddr("principal");
    address agent = makeAddr("agent");
    address recipient = makeAddr("recipient");

    function setUp() public {
        agentMandate = new AgentMandate(address(this));
        ComplianceProvider complianceProvider = new ComplianceProvider(address(this));
        complianceProvider.grantPrincipal(principal, keccak256("kyc"), 0);
        factory = new StandaloneExecutorFactory(agentMandate);
        agentMandate.grantRole(agentMandate.DEFAULT_ADMIN_ROLE(), address(factory));

        executor = factory.create(principal);
        token = new ERC20Mock();
        token.mint(address(executor), 1000);

        IAgentMandate.Action[] memory actions = new IAgentMandate.Action[](1);
        actions[0].action = bytes32(token.transfer.selector);
        actions[0].constraints = new IAgentMandate.Constraint[](1);
        actions[0].constraints[0] =
            IAgentMandate.Constraint(0, IAgentMandate.Check.EQUALS, bytes32(uint256(uint160(recipient))));
        IAgentMandate.Limit[] memory limits = new IAgentMandate.Limit[](1);
        limits[0] = IAgentMandate.Limit(
            address(token), IAgentMandate.Direction.OUTFLOW, 0, 100, type(uint256).max, 0, 0, 500, 0
        );
        IAgentMandate.GrantMandateParams memory params = IAgentMandate.GrantMandateParams({
            agent: agent,
            validFrom: 0,
            validUntil: uint48(block.timestamp + 1 days),
            principal: principal,
            complianceProvider: address(complianceProvider),
            identityRef: keccak256("kyc"),
            target: address(token),
            actions: actions,
            limits: limits,
            metadata: bytes32(0),
            deadline: 0
        });
        vm.prank(principal);
        agentMandate.grantMandate(params, "");
    }

    function test_AgentTransfersInsideMandate() public {
        vm.prank(agent);
        executor.execute(address(token), abi.encodeCall(token.transfer, (recipient, 100)));
        assertEq(token.balanceOf(recipient), 100);
        assertEq(token.balanceOf(address(executor)), 900);
        assertEq(agentMandate.getLimits(agent, principal, address(token))[0].cumulativeUsed, 100);
    }

    function test_RevertsOutsideMandate() public {
        vm.prank(agent);
        vm.expectRevert(
            abi.encodeWithSelector(
                StandaloneExecutor.CannotExecute.selector,
                agent,
                address(token),
                token.transfer.selector,
                IAgentMandate.MandateReason.CONSTRAINT_FAILED
            )
        );
        executor.execute(address(token), abi.encodeCall(token.transfer, (agent, 100)));
    }

    function test_RevertsOverCumulativeCap() public {
        vm.startPrank(agent);
        for (uint256 index = 0; index < 5; index++) {
            executor.execute(address(token), abi.encodeCall(token.transfer, (recipient, 100)));
        }
        vm.expectRevert(
            abi.encodeWithSelector(
                IAgentMandate.MandateBlocked.selector, IAgentMandate.MandateReason.OVER_CUMULATIVE_CAP
            )
        );
        executor.execute(address(token), abi.encodeCall(token.transfer, (recipient, 100)));
        vm.stopPrank();
    }

    function test_OnlyPrincipalWithdraws() public {
        vm.prank(agent);
        vm.expectRevert(StandaloneExecutor.NotPrincipal.selector);
        executor.withdraw(token, 1000);

        vm.prank(principal);
        executor.withdraw(token, 1000);
        assertEq(token.balanceOf(principal), 1000);
    }

    function test_FactoryCreatesOneExecutorPerPrincipal() public {
        assertTrue(agentMandate.hasRole(agentMandate.RECORDER_ROLE(), address(executor)));
        assertEq(executor.principal(), principal);
        assertEq(factory.executorOf(principal), address(executor));
        vm.expectRevert();
        factory.create(principal);
    }
}
