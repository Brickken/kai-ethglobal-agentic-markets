// SPDX-License-Identifier: MIT
pragma solidity ^0.8.35;

import {Script} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {AgentExecutor} from "../src/rams/AgentExecutor.sol";
import {AgentMandate} from "../src/rams/AgentMandate.sol";
import {ComplianceProvider} from "../src/rams/ComplianceProvider.sol";

/// @notice Deploys the RAMS stack with the PRIVATE_KEY_DEPLOYER_<chain> key. The deployer becomes the AgentMandate
///         admin and the ComplianceProvider operator.
/// @dev Sepolia: forge script script/Deploy.s.sol --rpc-url ethereum_sepolia --broadcast --slow --skip-simulation
///      Hedera:  forge script script/Deploy.s.sol --rpc-url hedera_test --broadcast --slow
contract Deploy is Script {
    function run()
        external
        returns (AgentMandate agentMandate, ComplianceProvider complianceProvider, AgentExecutor agentExecutor)
    {
        string memory chain;
        if (block.chainid == 1) chain = "ETHEREUM_MAINNET";
        else if (block.chainid == 11155111) chain = "ETHEREUM_SEPOLIA";
        else if (block.chainid == 296) chain = "HEDERA_TEST";
        uint256 deployerKey = vm.envUint(string.concat("PRIVATE_KEY_DEPLOYER_", chain));
        address deployer = vm.addr(deployerKey);

        vm.startBroadcast(deployerKey);

        agentMandate = new AgentMandate(deployer);
        complianceProvider = new ComplianceProvider(deployer);
        agentExecutor = new AgentExecutor(agentMandate);

        vm.stopBroadcast();

        if (vm.isContext(VmSafe.ForgeContext.ScriptBroadcast)) {
            vm.serializeAddress("deployment", "agentMandate", address(agentMandate));
            vm.serializeAddress("deployment", "complianceProvider", address(complianceProvider));
            string memory json = vm.serializeAddress("deployment", "agentExecutor", address(agentExecutor));
            string memory directory = string.concat(vm.projectRoot(), "/deployments");
            vm.createDir(directory, true);
            vm.writeJson(json, string.concat(directory, "/", vm.toString(block.chainid), ".json"));
        }
    }
}
