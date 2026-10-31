// Regenerates packages/types/schemas/*.json from the runtime schemas.
import { writeFileSync } from 'node:fs';
import { jsonSchemas } from '../src/index.ts';

const dir = new URL('../schemas/', import.meta.url);
for (const [file, schema] of Object.entries(jsonSchemas())) {
  writeFileSync(new URL(file, dir), JSON.stringify(schema, null, 2) + '\n');
  console.log(`wrote schemas/${file}`);
}
