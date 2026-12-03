// The app's behaviours as screen tests: the shared cases (cases.mjs), run on the page model.
import { open, test } from '@luxel-framework/cli/test';
import { cases } from './cases.mjs';
import { runSteps } from './steps.mjs';

for (const { name, steps } of cases) test(name, (t) => runSteps(steps, { open, t }));
