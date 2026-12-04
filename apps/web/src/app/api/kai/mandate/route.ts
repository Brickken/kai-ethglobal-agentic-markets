import { addressSchema } from '@kai/shared';
import { readAgentMandate } from '@/server/agentReads';
import { withOperator } from '@/server/operatorRoute';

export function GET(request: Request) {
  return withOperator(request, async () => {
    const target = new URL(request.url).searchParams.get('target') ?? undefined;
    if (!addressSchema.optional().safeParse(target).success) {
      return { ok: false, status: 400, message: 'The mandate target must be an EVM address.' };
    }
    return readAgentMandate(target);
  });
}
