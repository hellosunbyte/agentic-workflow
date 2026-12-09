import { z } from 'zod';
import { TASK_LIMITS } from '@control-room/shared';

/**
 * Agents end their reply with a fenced ```json block. We take the last one (or the last
 * balanced {...} object as a fallback) and validate it.
 */
export function extractJson(text: string): unknown {
  const fences = [...text.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/g)];
  for (const m of fences.reverse()) {
    try {
      return JSON.parse(m[1]!);
    } catch {
      /* try the next one */
    }
  }
  // Fallback: last top-level {...}
  for (let end = text.lastIndexOf('}'); end >= 0; end = text.lastIndexOf('}', end - 1)) {
    let depth = 0;
    for (let i = end; i >= 0; i--) {
      if (text[i] === '}') depth++;
      else if (text[i] === '{' && --depth === 0) {
        try {
          return JSON.parse(text.slice(i, end + 1));
        } catch {
          break;
        }
      }
    }
  }
  throw new Error('The agent did not return a JSON result');
}

export function parseOutput<T>(schema: z.ZodType<T>, text: string): T {
  const result = schema.safeParse(extractJson(text));
  if (!result.success) {
    throw new Error(
      `The agent's result was not in the expected format: ${result.error.issues[0]?.message ?? ''}`,
    );
  }
  return result.data;
}

const str = (max: number) => z.string().trim().min(1).max(max);

export const planSchema = z.object({
  milestones: z
    .array(
      z.object({
        title: str(200),
        tasks: z
          .array(
            z.object({
              key: str(40),
              title: str(TASK_LIMITS.title),
              body: z.string().max(TASK_LIMITS.body).default(''),
              acceptanceCriteria: z
                .array(z.string().max(TASK_LIMITS.criterion))
                .max(TASK_LIMITS.acceptanceCriteria)
                .default([]),
              dependsOn: z.array(z.string()).max(20).default([]),
            }),
          )
          .min(1)
          .max(60),
      }),
    )
    .min(1)
    .max(12),
});
export type PlanOutput = z.infer<typeof planSchema>;

/** Preplanning only consumes a message; task-shaped fields from a model are deliberately ignored. */
export const plannerDiscussionSchema = z.object({ message: str(20000) });

/** A chat reply may explain the current plan without proposing a replacement. */
export const plannerReplySchema = z
  .object({
    status: z.enum(['needs_input', 'ready', 'discussion']).optional(),
    message: str(20000).optional(),
    milestones: planSchema.shape.milestones.optional(),
  })
  .refine((reply) => Boolean(reply.message || reply.milestones), {
    message: 'Return a message or an updated plan',
  })
  .refine((reply) => reply.status !== 'needs_input' || Boolean(reply.message), {
    message: 'A clarification request must include a question',
  })
  .refine((reply) => reply.status !== 'discussion' || Boolean(reply.message), {
    message: 'A discussion reply must include a message',
  });

const option = z.object({ label: str(200), detail: z.string().max(1000).default('') });

export const developerSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('done'), summary: z.string().max(4000).default('') }),
  z.object({
    status: z.literal('needs_decision'),
    question: str(300),
    context: z.string().max(4000).default(''),
    options: z.array(option).min(2).max(4),
    recommendation: z.number().int().min(0).nullable().default(null),
  }),
]);
export type DeveloperOutput = z.infer<typeof developerSchema>;

export const qaSchema = z.object({
  result: z.enum(['pass', 'fail']),
  report: z.string().max(8000).default(''),
});
export type QaOutput = z.infer<typeof qaSchema>;

export const reviewSchema = z.object({
  verdict: z.enum(['approve', 'request_changes']),
  summary: z.string().max(4000).default(''),
  comments: z.array(z.string().max(2000)).max(30).default([]),
  /** The change alters a module's public interface (exports, API, file format, schema). */
  interfaceChange: z.boolean().default(false),
  risk: z.enum(['low', 'medium', 'high']).default('low'),
});
export type ReviewOutput = z.infer<typeof reviewSchema>;
