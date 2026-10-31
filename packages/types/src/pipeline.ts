import { anyOf, array, object, record, string, unknown, type Infer } from './schema.ts';

/** `{ "source": "vault:stream.mp4" }` – reads one vault item by name or id. */
export const SourceStepSchema = object({ source: string({ pattern: /^vault:.+$/ }) });
export type SourceStep = Infer<typeof SourceStepSchema>;

/** `{ "app": "highlights@^1", "options": { "top": 5 } }` */
export const AppStepSchema = object(
  { app: string({ pattern: /^[a-z][a-z0-9-]*(@[^\s]+)?$/ }), options: record(unknown()) },
  { optional: ['options'] },
);
export type AppStep = Infer<typeof AppStepSchema>;

export const StepSchema = anyOf(SourceStepSchema, AppStepSchema);
export type Step = SourceStep | AppStep;

export const PipelineSchema = object(
  { name: string(), steps: array(StepSchema, { minItems: 1 }) },
  { optional: ['name'], description: 'Pipeline OS pipeline file. Both shells compile to this.' },
);
export interface Pipeline {
  name?: string;
  steps: Step[];
}

export const isSourceStep = (s: Step): s is SourceStep => 'source' in s;
