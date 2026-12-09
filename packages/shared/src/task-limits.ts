/** Limits shared by manual task edits and complete plans returned by the planner. */
export const TASK_LIMITS = {
  title: 200,
  body: 20000,
  acceptanceCriteria: 30,
  criterion: 500,
} as const;
