import { BaseError, ContractFunctionRevertedError, decodeErrorResult, type Hex } from 'viem';
import { agentMandateAbi, mandateReasonFromIndex, standaloneExecutorAbi } from '@kai/shared';

type MandateAbiItem = (typeof agentMandateAbi)[number];

const mandateErrors = agentMandateAbi.filter(
  (item): item is Extract<MandateAbiItem, { type: 'error' }> => item.type === 'error',
);

/**
 * ABI for calling execute on the executor: the principal's EOA delegated to the AgentExecutor with EIP-7702, or the
 * principal's StandaloneExecutor. Both share execute and its errors. Includes the registry's errors because
 * MandateBlocked bubbles up from recordExecution through the executor.
 */
export const accountExecutionAbi = [...standaloneExecutorAbi, ...mandateErrors];

function reasonFromError(errorName: string | undefined, args: readonly unknown[] | undefined): string | undefined {
  if (errorName === 'CannotExecute') {
    return mandateReasonFromIndex(Number(args?.[3]));
  }
  if (errorName === 'MandateBlocked') {
    return mandateReasonFromIndex(Number(args?.[0]));
  }
  if (errorName === 'CallFailed') {
    return 'CALL_FAILED';
  }
  return errorName;
}

/** Decodes raw revert data from the executor or the registry into a mandate reason or an error name. */
export function decodeRevertData(data: Hex): string {
  try {
    const decoded = decodeErrorResult({ abi: accountExecutionAbi, data });
    return reasonFromError(decoded.errorName, decoded.args) ?? 'UNKNOWN_REVERT';
  } catch {
    return 'UNKNOWN_REVERT';
  }
}

/** Turns a viem error from simulate or write into a short reason, preferring the mandate reason. */
export function describeRevert(error: unknown): string {
  if (error instanceof BaseError) {
    const reverted = error.walk((cause) => cause instanceof ContractFunctionRevertedError);
    if (reverted instanceof ContractFunctionRevertedError) {
      const fromData = reasonFromError(reverted.data?.errorName, reverted.data?.args);
      if (fromData) {
        return fromData;
      }
      if (reverted.raw) {
        return decodeRevertData(reverted.raw);
      }
      return reverted.reason ?? reverted.shortMessage;
    }
    const rawDataHolder = error.walk((cause) => {
      const data = (cause as { data?: unknown } | null)?.data;
      return typeof data === 'string' && /^0x[0-9a-fA-F]{8,}$/.test(data);
    }) as { data?: Hex } | null;
    if (rawDataHolder?.data) {
      const decoded = decodeRevertData(rawDataHolder.data);
      if (decoded !== 'UNKNOWN_REVERT') {
        return decoded;
      }
    }
    return error.shortMessage;
  }
  return error instanceof Error ? error.message : String(error);
}
