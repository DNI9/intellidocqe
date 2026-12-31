import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { buildOpenApiDocument } from '../packages/contracts/dist/index.js';

const outputPath = fileURLToPath(
  new URL('../docs/openapi.json', import.meta.url),
);
const doc = buildOpenApiDocument();
await writeFile(outputPath, `${JSON.stringify(doc, null, 2)}\n`, 'utf8');
console.log(
  `Wrote docs/openapi.json (${Object.keys(doc.paths).length} paths, ${Object.keys(doc.components.schemas).length} schemas)`,
);
