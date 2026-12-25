// Runs the browser's schemaLoader functions on JSON from stdin, for the Python parity tests.
import { readFileSync } from 'node:fs';
import { getLegacyViewInfo, getTechnicalFieldName, getFieldDescription, isKeyInMaster, isFieldInMasterSchema } from '../../../frontend/src/utils/schemaLoader';

const cases: { fn: string; args: any[] }[] = JSON.parse(readFileSync(0, 'utf-8'));
const fns: Record<string, (...a: any[]) => any> = { getLegacyViewInfo, getTechnicalFieldName, getFieldDescription, isKeyInMaster, isFieldInMasterSchema };
process.stdout.write(JSON.stringify(cases.map((c) => fns[c.fn](...c.args))));
