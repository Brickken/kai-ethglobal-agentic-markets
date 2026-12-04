import { Client, TopicCreateTransaction } from '@hiero-ledger/sdk';
import { hcsTopicExplorerUrl } from '@kai/shared';
import { parseHederaPrivateKey } from '../audit/hcs.ts';
import { loadConfig } from '../config.ts';

/**
 * Creates a Hedera Testnet HCS topic for Kai's audit trail.
 * Env (apps/agent/.env): HEDERA_OPERATOR_ID, HEDERA_OPERATOR_KEY, optional KAI_HCS_TOPIC_MEMO.
 */
loadConfig();
const operatorId = process.env.HEDERA_OPERATOR_ID?.trim();
const operatorKey = process.env.HEDERA_OPERATOR_KEY?.trim();
if (!operatorId || !operatorKey) {
  throw new Error('Set HEDERA_OPERATOR_ID and HEDERA_OPERATOR_KEY in apps/agent/.env to create an HCS topic.');
}

const memo = process.env.KAI_HCS_TOPIC_MEMO?.trim() || 'Kai ETHGlobal RAMS Audit Trail';
const client = Client.forTestnet();
client.setOperator(operatorId, parseHederaPrivateKey(operatorKey));

try {
  const tx = new TopicCreateTransaction().setTopicMemo(memo);
  const response = await tx.execute(client);
  const receipt = await response.getReceipt(client);
  const topicId = receipt.topicId?.toString();
  if (!topicId) {
    throw new Error('TopicCreateTransaction receipt did not include a topicId.');
  }
  console.log(`Created HCS topic: ${topicId}`);
  console.log(`Explorer: ${hcsTopicExplorerUrl(296, topicId)}`);
  console.log(`Set KAI_HCS_TOPIC_ID=${topicId} in apps/agent/.env`);
} finally {
  client.close();
}
