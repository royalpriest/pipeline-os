export * from './schema.ts';
export * from './catalogue.ts';
export * from './typeref.ts';
export * from './manifest.ts';
export * from './pipeline.ts';
export * from './protocol.ts';
export * from './vault-item.ts';

import { ManifestSchema } from './manifest.ts';
import { PipelineSchema } from './pipeline.ts';
import { AppToKernelSchema, KernelToAppSchema } from './protocol.ts';
import type { JsonSchema } from './schema.ts';

/** The published JSON Schemas, generated from the runtime schemas. */
export function jsonSchemas(): Record<string, JsonSchema> {
  const wrap = (id: string, title: string, body: JsonSchema): JsonSchema => ({
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: `https://pipeline-os.dev/schemas/${id}`,
    title,
    ...body,
  });
  return {
    'manifest.schema.json': wrap('manifest.schema.json', 'App manifest (pipe.json)', ManifestSchema.json()),
    'pipeline.schema.json': wrap('pipeline.schema.json', 'Pipeline file', PipelineSchema.json()),
    'kernel-to-app.schema.json': wrap('kernel-to-app.schema.json', 'Kernel → app message', KernelToAppSchema.json()),
    'app-to-kernel.schema.json': wrap('app-to-kernel.schema.json', 'App → kernel message', AppToKernelSchema.json()),
  };
}
