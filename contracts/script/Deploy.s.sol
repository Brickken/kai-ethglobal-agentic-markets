// SPDX-License-Identifier: MIT
pragma solidity ^0.8.35;

import {Script} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {StandaloneExecutorFactory} from "../src/StandaloneExecutorFactory.sol";
import {AgentExecutor} from "../src/rams/AgentExecutor.sol";
import {AgentMandate} from "../src/rams/AgentMandate.sol";
import {ComplianceProvider} from "../src/rams/ComplianceProvider.sol";

/// @notice Deploys the RAMS stack with the PRIVATE_KEY_DEPLOYER_<chain> key. The deployer becomes the AgentMandate
///         admin and the ComplianceProvider operator. The StandaloneExecutorFactory gets DEFAULT_ADMIN_ROLE to grant
///         RECORDER_ROLE to the executors it deploys.
/// @dev Sepolia: forge script script/Deploy.s.sol --rpc-url ethereum_sepolia --broadcast --slow --skip-simulation
///      Hedera:  forge script script/Deploy.s.sol --rpc-url hedera_test --broadcast --slow
contract Deploy is Script {
    function run()
        external
        returns (
            AgentMandate agentMandate,
            ComplianceProvider complianceProvider,
            AgentExecutor agentExecutor,
            StandaloneExecutorFactory standaloneExecutorFactory
        )
    {
        string memory chain;
        if (block.chainid == 1) chain = "ETHEREUM_MAINNET";
        else if (block.chainid == 11155111) chain = "ETHEREUM_SEPOLIA";
        else if (block.chainid == 296) chain = "HEDERA_TEST";
        else if (block.chainid == 31337) chain = "ANVIL";
        uint256 deployerKey = vm.envUint(string.concat("PRIVATE_KEY_DEPLOYER_", chain));
        address deployer = vm.addr(deployerKey);

        vm.startBroadcast(deployerKey);

        agentMandate = new AgentMandate(deployer);
        complianceProvider = new ComplianceProvider(deployer);
        agentExecutor = new AgentExecutor(agentMandate);
        standaloneExecutorFactory = new StandaloneExecutorFactory(agentMandate);
        agentMandate.grantRole(agentMandate.DEFAULT_ADMIN_ROLE(), address(standaloneExecutorFactory));

        vm.stopBroadcast();

        if (vm.isContext(VmSafe.ForgeContext.ScriptBroadcast)) {
            vm.serializeUint("deployment", "chainId", block.chainid);
            vm.serializeAddress("deployment", "deployer", deployer);
            vm.serializeUint("deployment", "deployedAtBlock", block.number);
            vm.serializeAddress("deployment", "agentMandate", address(agentMandate));
            vm.serializeAddress("deployment", "complianceProvider", address(complianceProvider));
            vm.serializeAddress("deployment", "agentExecutor", address(agentExecutor));
            string memory json =
                vm.serializeAddress("deployment", "standaloneExecutorFactory", address(standaloneExecutorFactory));
            string memory directory = string.concat(vm.projectRoot(), "/deployments");
            vm.createDir(directory, true);
            vm.writeJson(json, string.concat(directory, "/", vm.toString(block.chainid), ".json"));
        }
    }
}
