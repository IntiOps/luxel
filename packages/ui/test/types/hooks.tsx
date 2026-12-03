// @ts-expect-error @luxel-framework/ui has no hooks (useState does not exist)
import { useState } from '@luxel-framework/ui';

export const unused = useState;
