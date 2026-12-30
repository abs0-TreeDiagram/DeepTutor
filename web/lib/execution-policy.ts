export const executionPolicies = ['auto', 'deny', 'full'] as const
export type ExecutionPolicy = (typeof executionPolicies)[number]

export const policyLabels: Record<ExecutionPolicy, string> = {
  auto: 'Automatic review',
  deny: 'Block code execution',
  full: 'Full permissions',
}

export const policyDetails: Record<ExecutionPolicy, string> = {
  auto: 'The review model receives the complete code, standard input and a short excerpt from the task. Review can miss file access outside the project.',
  deny: 'The tutor can still manage authorized project files without running code.',
  full: 'Code runs without review. On this computer it may read or change files outside the project using the account that runs DeepTutor.',
}

export function isExecutionPolicy(value: unknown): value is ExecutionPolicy {
  return executionPolicies.some(policy => policy === value)
}
