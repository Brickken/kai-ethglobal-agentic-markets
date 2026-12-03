// Reference ABI for KaiVault (extends ERC-8226 AgentExecutor for chains without EIP-7702, such as Hedera Testnet).
// Replace with a generated artifact from scripts/export-abis.mjs once contracts/src/KaiVault.sol lands.
export const kaiVaultAbi = [
  {
    type: 'constructor',
    inputs: [
      { name: 'ramsRegistry', type: 'address', internalType: 'contract IAgentMandate' },
      { name: 'vaultOwner', type: 'address', internalType: 'address' },
    ],
    stateMutability: 'nonpayable',
  },
  {
    type: 'receive',
    stateMutability: 'payable',
  },
  {
    type: 'function',
    name: 'execute',
    inputs: [
      { name: 'target', type: 'address', internalType: 'address' },
      { name: 'data', type: 'bytes', internalType: 'bytes' },
    ],
    outputs: [{ name: 'returnData', type: 'bytes', internalType: 'bytes' }],
    stateMutability: 'nonpayable',
  },
  {
    type: 'function',
    name: 'executePayable',
    inputs: [
      { name: 'target', type: 'address', internalType: 'address' },
      { name: 'data', type: 'bytes', internalType: 'bytes' },
      { name: 'value', type: 'uint256', internalType: 'uint256' },
    ],
    outputs: [{ name: 'returnData', type: 'bytes', internalType: 'bytes' }],
    stateMutability: 'nonpayable',
  },
  {
    type: 'function',
    name: 'feeBudget',
    inputs: [],
    outputs: [{ name: '', type: 'uint256', internalType: 'uint256' }],
    stateMutability: 'view',
  },
  {
    type: 'function',
    name: 'feeCapPerCall',
    inputs: [],
    outputs: [{ name: '', type: 'uint256', internalType: 'uint256' }],
    stateMutability: 'view',
  },
  {
    type: 'function',
    name: 'isValidSignature',
    inputs: [
      { name: 'hash', type: 'bytes32', internalType: 'bytes32' },
      { name: 'signature', type: 'bytes', internalType: 'bytes' },
    ],
    outputs: [{ name: '', type: 'bytes4', internalType: 'bytes4' }],
    stateMutability: 'view',
  },
  {
    type: 'function',
    name: 'onERC721Received',
    inputs: [
      { name: '', type: 'address', internalType: 'address' },
      { name: '', type: 'address', internalType: 'address' },
      { name: '', type: 'uint256', internalType: 'uint256' },
      { name: '', type: 'bytes', internalType: 'bytes' },
    ],
    outputs: [{ name: '', type: 'bytes4', internalType: 'bytes4' }],
    stateMutability: 'nonpayable',
  },
  {
    type: 'function',
    name: 'owner',
    inputs: [],
    outputs: [{ name: '', type: 'address', internalType: 'address' }],
    stateMutability: 'view',
  },
  {
    type: 'function',
    name: 'ownerCall',
    inputs: [
      { name: 'target', type: 'address', internalType: 'address' },
      { name: 'value', type: 'uint256', internalType: 'uint256' },
      { name: 'data', type: 'bytes', internalType: 'bytes' },
    ],
    outputs: [{ name: 'returnData', type: 'bytes', internalType: 'bytes' }],
    stateMutability: 'nonpayable',
  },
  {
    type: 'function',
    name: 'rams',
    inputs: [],
    outputs: [{ name: '', type: 'address', internalType: 'contract IAgentMandate' }],
    stateMutability: 'view',
  },
  {
    type: 'function',
    name: 'setFeeLimits',
    inputs: [
      { name: 'capPerCall', type: 'uint256', internalType: 'uint256' },
      { name: 'budget', type: 'uint256', internalType: 'uint256' },
    ],
    outputs: [],
    stateMutability: 'nonpayable',
  },
  {
    type: 'event',
    name: 'FeeLimitsSet',
    inputs: [
      { name: 'capPerCall', type: 'uint256', indexed: false, internalType: 'uint256' },
      { name: 'budget', type: 'uint256', indexed: false, internalType: 'uint256' },
    ],
    anonymous: false,
  },
  {
    type: 'error',
    name: 'CallFailed',
    inputs: [{ name: 'returnData', type: 'bytes', internalType: 'bytes' }],
  },
  {
    type: 'error',
    name: 'CannotExecute',
    inputs: [
      { name: 'agent', type: 'address', internalType: 'address' },
      { name: 'target', type: 'address', internalType: 'address' },
      { name: 'selector', type: 'bytes4', internalType: 'bytes4' },
      { name: 'reason', type: 'uint8', internalType: 'enum IAgentMandate.MandateReason' },
    ],
  },
  {
    type: 'error',
    name: 'FeeOverBudget',
    inputs: [
      { name: 'value', type: 'uint256', internalType: 'uint256' },
      { name: 'budget', type: 'uint256', internalType: 'uint256' },
    ],
  },
  {
    type: 'error',
    name: 'FeeOverCap',
    inputs: [
      { name: 'value', type: 'uint256', internalType: 'uint256' },
      { name: 'cap', type: 'uint256', internalType: 'uint256' },
    ],
  },
  {
    type: 'error',
    name: 'InvalidData',
    inputs: [],
  },
  {
    type: 'error',
    name: 'NotOwner',
    inputs: [],
  },
  {
    type: 'error',
    name: 'OwnerCallFailed',
    inputs: [{ name: 'returnData', type: 'bytes', internalType: 'bytes' }],
  },
  {
    type: 'error',
    name: 'ReentrancyGuardReentrantCall',
    inputs: [],
  },
] as const;
